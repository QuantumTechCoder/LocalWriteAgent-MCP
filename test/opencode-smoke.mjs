// Run against a disposable local relay. No model credentials or user repositories are needed.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { TunnelClient } from '../agent/dist/client.js';
import { RpcHandler } from '../agent/dist/rpcHandler.js';
import { SandboxManager } from '../agent/dist/security/sandbox.js';
import { PermissionEngine } from '../agent/dist/security/permissions.js';
import { promptQueue } from '../agent/dist/prompt/interactive.js';
import { validateOpenCodeConfig } from '../agent/dist/opencode/config.js';
import { DockerWorker } from '../agent/dist/opencode/docker-worker.js';
import { OpenCodeV2Backend } from '../agent/dist/opencode/backend/v2.js';
import { OpenCodeSessionTools } from '../agent/dist/opencode/session-tools.js';
import { SessionStore } from '../agent/dist/opencode/session-store.js';
import { reviewAndApply } from '../agent/dist/opencode/review.js';

const relayUrl = 'http://127.0.0.1:17864';
const session_id = 'ses_fixture';
const token = 'fixture_token_'.repeat(4);
const key = 'SMOKELWA12';
const marker = 'sk-fixturePrivateMarker';

async function waitFor(check) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail('Timed out waiting for the local relay or task');
}

async function call(name, args = {}, session_key = key) {
  const response = await fetch(relayUrl + '/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name, arguments: { session_key, ...args } } }),
  });
  const { result } = await response.json();
  return result;
}

async function tool(name, args, owner) {
  const result = await call('opencode_' + name, { opencode_token: token, ...args }, owner);
  return JSON.parse(result.content[0].text);
}

async function complete({ task_id }) {
  assert.ok(task_id);
  await waitFor(async () => {
    const status = await tool('get_status', { task_id });
    assert.ok(['PENDING', 'RUNNING', 'COMPLETED'].includes(status.status), JSON.stringify(status));
    return status.status === 'COMPLETED';
  });
  return tool('get_result', { task_id });
}

test('MCP approvals, isolation, redaction and review', { timeout: 90000 }, async (t) => {
  const dataDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'lwa-smoke-')));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => dataDir);
  const repo = path.join(dataDir, 'repo');
  await mkdir(repo);
  const file = path.join(repo, 'demo.txt');
  await writeFile(file, 'before\n');
  const git = (...args) => execFileSync('git', args, { cwd: repo });
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('add', 'demo.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');

  const image = process.env.LWA_TEST_IMAGE;
  const config = validateOpenCodeConfig({
    enabled: true, allowedDirectories: [repo], dataDir, dockerTasks: true,
    dockerTest: { auto: false, image: image || 'sha256:' + '0'.repeat(64),
      command: ['node', '-e', `require('node:assert/strict').equal(require('node:fs').readFileSync('demo.txt','utf8').trim(),'after');
        require('node:assert/strict').deepEqual(Object.keys(require('node:os').networkInterfaces()),['lo']);
        console.log('passed ${marker}')`] },
  });
  const store = new SessionStore(dataDir, key, true);
  await store.save({ sessionId: session_id, workingDir: repo, createdAt: Date.now(), agent: 'build',
    title: 'smoke', model: null, status: 'active', execution: 'docker' });
  const worker = new DockerWorker(dataDir, session_id);
  const checkout = await worker.checkout(repo);
  if (!image) {
    t.mock.method(DockerWorker.prototype, 'test', async () =>
      ({ status: 'completed', exitCode: 0, output: 'passed ' + marker }));
  }
  if (process.env.LWA_LIVE_WORKER === '1') {
    t.after(async () => worker.stop());
  } else {
    t.mock.method(DockerWorker.prototype, 'start', async () => ({ url: 'http://127.0.0.1:4096', password: 'fixture' }));
  }
  t.mock.method(OpenCodeV2Backend.prototype, 'prepareTask', async () => {});
  t.mock.method(OpenCodeV2Backend.prototype, 'sessionUsage', async () => null);
  const turn = t.mock.method(OpenCodeV2Backend.prototype, 'runTurn', async () => {
    await writeFile(path.join(checkout.workspace, 'demo.txt'), 'after\n');
    return { outcome: 'succeeded', summary: 'Updated demo.txt' };
  });

  const output = t.mock.method(console, 'log', () => {});
  const sandbox = new SandboxManager(repo);
  const permissions = new PermissionEngine(sandbox, false);
  const connect = (sessionKey) => {
    const sessions = new OpenCodeSessionTools(config, {}, sessionKey, token);
    const rpcHandler = new RpcHandler(sandbox, permissions, {}, sessions);
    const client = new TunnelClient({ relayUrl, sessionKey, rpcHandler });
    client.connect();
    t.after(() => client.close());
  };
  const tunnels = async () => (await (await fetch(relayUrl + '/health')).json()).active_tunnels;
  await waitFor(async () => (await tunnels().catch(() => -1)) === 0);
  const listener = spawn(process.execPath, [
    fileURLToPath(new URL('../agent/dist/index.js', import.meta.url)),
    '--relay', relayUrl, '--dir', repo, '--key', 'FILESLWA12',
  ], { env: { ...process.env, HOME: dataDir, USERPROFILE: dataDir } });
  t.after(() => listener.kill());
  let banner = '';
  listener.stdout.on('data', chunk => { banner += chunk; });
  listener.stderr.on('data', chunk => { banner += chunk; });
  connect(key);
  connect('OTHERLWA12');
  await waitFor(async () => await tunnels() === 3);
  assert.match((await call('list_tree', {}, 'FILESLWA12')).content[0].text, /demo.txt/);
  assert.match(banner, /Session Key/);
  assert.ok(!banner.includes('FILESLWA12'));
  assert.equal((await tool('health', {}, 'FILESLWA12')).code, 'OPENCODE_DISABLED');
  assert.equal((await call('opencode_health', {}, 'WRONGKEY12')).isError, true);

  // Simulate terminal input only in this isolated test process.
  for (const stream of [process.stdin, process.stdout]) Object.defineProperty(stream, 'isTTY', { value: true, configurable: true });
  let answer = 'n';
  const ask = t.mock.method(promptQueue, 'ask', async () => answer);
  const args = { session_id, description: 'Edit demo.txt' };
  assert.equal((await tool('run_task', { ...args, opencode_token: 'wrong' })).code, 'OPENCODE_UNAUTHORIZED');
  assert.equal(ask.mock.callCount(), 0);
  assert.equal((await tool('run_task', args)).code, 'OPENCODE_PERMISSION_DENIED');
  assert.equal(turn.mock.callCount(), 0);
  for (const mode of ['archive', 'delete']) {
    assert.equal((await tool('close_session', { session_id, mode })).code, 'OPENCODE_PERMISSION_DENIED');
    assert.match(ask.mock.calls.at(-1).arguments[0], new RegExp(mode, 'i'));
  }
  answer = 'y';
  const task = await tool('run_task', args);
  assert.equal((await complete(task)).changed_files[0].path, 'demo.txt');
  assert.equal(turn.mock.callCount(), 1);
  assert.equal((await tool('get_result', { task_id: task.task_id }, 'OTHERLWA12')).code, 'TASK_NOT_FOUND');
  assert.match((await tool('get_diff', { session_id })).diff_text, /\+after/);
  const checks = await tool('run_tests', { session_id });
  assert.equal((await complete(checks)).tests.commands[0].exit_code, 0);
  assert.equal((await tool('get_logs', { task_id: checks.task_id })).text.trim(), 'passed [REDACTED]');
  assert.equal(ask.mock.callCount(), 5);
  const logs = await (await fetch(relayUrl + '/logs')).text() + JSON.stringify(output.mock.calls.map(c => c.arguments));
  for (const secret of [marker, key, token, 'Edit demo.txt']) assert.ok(!logs.includes(secret));
  answer = 'n';
  assert.equal(await reviewAndApply(checkout, dataDir, 5), false);
  assert.equal(await readFile(file, 'utf8'), 'before\n');
  answer = 'y';
  assert.equal(await reviewAndApply(checkout, dataDir, 5), true);
  assert.equal(await readFile(file, 'utf8'), 'after\n');
  assert.equal(git('diff', '--name-only').toString().trim(), 'demo.txt');
});

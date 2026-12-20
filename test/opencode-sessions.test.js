import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SessionStore } from '../agent/dist/opencode/session-store.js';
import { resolveWorkspace } from '../agent/dist/opencode/workspace-guard.js';
import { OpenCodeSessionTools } from '../agent/dist/opencode/session-tools.js';
import { validateOpenCodeConfig } from '../agent/dist/opencode/config.js';

test('workspace guard requires an existing real directory under an approved root', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lwa-workspace-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const outside = path.join(root, 'repo-other');
  await mkdir(repo);
  await mkdir(outside);
  await symlink(outside, path.join(repo, 'escape'), 'junction');
  assert.equal(await resolveWorkspace(repo, [repo]), await resolveWorkspace(repo, [root]));
  for (const dir of [outside, path.join(repo, 'escape'), path.join(repo, 'missing'), `${repo}/../repo`]) {
    await assert.rejects(resolveWorkspace(dir, [repo]), { code: 'DIRECTORY_NOT_ALLOWED' });
  }
  await assert.rejects(resolveWorkspace(repo, [path.parse(repo).root]), { code: 'DIRECTORY_NOT_ALLOWED' });
});

test('session ownership is isolated, survives reload, and preserves closed records', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lwa-sessions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new SessionStore(root, 'KEYFIRST12', true);
  const foreign = new SessionStore(root, 'KEYSECOND1', true);
  const record = {
    sessionId: 'ses_fixture', workingDir: root, title: 'fixture', createdAt: Date.now(),
    agent: 'build', model: null, status: 'active',
  };
  await store.save(record);
  assert.equal(await foreign.get(record.sessionId), null);
  assert.deepEqual(await foreign.list(), []);
  assert.equal(await store.get('../ses_fixture'), null);
  const restarted = new SessionStore(root, 'KEYFIRST12', true);
  assert.deepEqual(await restarted.list(), [record]);
  await restarted.save({ ...record, status: 'closed' });
  assert.equal((await store.get(record.sessionId)).status, 'closed');
});

test('session tools require the separate token before accessing the backend or workspace', async () => {
  const config = validateOpenCodeConfig({});
  const token = 'a'.repeat(43);
  const tools = new OpenCodeSessionTools(config, {}, 'KEYFIRST12', token);
  const code = (result) => JSON.parse(result.content[0].text).code;
  assert.equal(code(await tools.handle('opencode_create_session', {})), 'OPENCODE_UNAUTHORIZED');
  assert.equal(code(await tools.handle('opencode_create_session', { opencode_token: 'wrong' })), 'OPENCODE_UNAUTHORIZED');
  assert.equal(code(await tools.handle('opencode_create_session', { opencode_token: token })), 'DIRECTORY_NOT_ALLOWED');
});

test('creating a session requires fresh approval after authentication and workspace validation', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lwa-permission-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = validateOpenCodeConfig({ enabled: true, allowedDirectories: [root], dataDir: root });
  const token = 'a'.repeat(43);
  let runs = 0;
  const tools = new OpenCodeSessionTools(config, { ownedConnection: async () => { runs++; return null; } }, 'KEYFIRST12', token);
  const args = { opencode_token: token, working_dir: root };
  const code = (result) => JSON.parse(result.content[0].text).code;
  let prompts = 0;
  const deny = async () => { prompts++; return false; };
  await tools.handle('opencode_create_session', { ...args, opencode_token: 'wrong' }, deny);
  await tools.handle('opencode_run_task', { ...args, session_id: 'ses_other' }, deny);
  assert.equal(prompts, 0);
  assert.equal(code(await tools.handle('opencode_create_session', args, deny)), 'OPENCODE_PERMISSION_DENIED');
  assert.equal(runs, 0);
  await tools.handle('opencode_create_session', args, async () => {
    prompts++;
    assert.equal(runs, 0);
    return true;
  });
  assert.equal(runs, 1);
  await tools.handle('opencode_create_session', args, deny);
  assert.equal(prompts, 3);
  assert.equal(runs, 1);
});

for (const scenario of ['approve', 'non-interactive', 'timeout', 'closed', 'moved']) {
  test(`listener gates legacy work on startup and concurrent reads (${scenario})`, async (t) => {
    await checkRecovery(t, scenario);
  });
}

async function checkRecovery(t, scenario) {
  const { createHash } = await import('node:crypto');
  const { realpath, writeFile } = await import('node:fs/promises');
  const { setTimeout: delay } = await import('node:timers/promises');
  const { DockerWorker } = await import('../agent/dist/opencode/docker-worker.js');
  const { OpenCodeV2Backend } = await import('../agent/dist/opencode/backend/v2.js');
  const { promptQueue } = await import('../agent/dist/prompt/interactive.js');
  const token = 'a'.repeat(43);
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), `lwa-restore-${token}-`)));
  for (const [name, value] of Object.entries({ LOCALWRITEAGENT_OPENCODE_TOKEN: token, PWD: root })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => previous === undefined ? delete process.env[name] : process.env[name] = previous);
  }
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = 'KEYFIRST12';
  const config = validateOpenCodeConfig({ enabled: true, dockerTasks: true, allowedDirectories: [root], dataDir: root,
    dockerTest: { image: 'local@sha256:' + '1'.repeat(64), command: ['test'] } });
  const store = new SessionStore(root, key, true);
  const session = { sessionId: 'ses_fixture', workingDir: root, createdAt: Date.now(), execution: 'docker',
    agent: 'build', model: null, status: 'active' };
  if (scenario === 'closed') session.status = 'closed';
  if (scenario === 'moved') session.workingDir = path.join(root, 'moved');
  await store.save(session);
  const directory = path.join(root, 'tasks', createHash('sha256').update(key).digest('hex'));
  await mkdir(directory, { recursive: true });
  const task_id = 't_' + '1'.repeat(32);
  const created = Date.now();
  await writeFile(path.join(directory, task_id + '.json'), JSON.stringify({
    task_id, session_id: session.sessionId, directory: root, messageId: 'msg_fixture', status: 'PENDING',
    prompt: 'private request', agent: 'build', model: null, created, updated: created, progress: [],
    history: [{ state: 'PENDING', at: created }],
  }));
  const counts = { prompts: 0, starts: 0, turns: 0, checks: 0 };
  for (const stream of [process.stdin, process.stdout]) {
    const descriptor = Object.getOwnPropertyDescriptor(stream, 'isTTY');
    Object.defineProperty(stream, 'isTTY', { configurable: true, value: scenario !== 'non-interactive' });
    t.after(() => descriptor ? Object.defineProperty(stream, 'isTTY', descriptor) : delete stream.isTTY);
  }
  let answer, question, rejectPrompt, promptId, cancelled;
  if (scenario === 'timeout') {
    config.approvalTimeoutSec = 0.01;
    t.mock.method(promptQueue, 'cancel', (id) => {
      cancelled = id;
      rejectPrompt(new Error('REQUEST_CANCELLED'));
    });
  }
  t.mock.method(promptQueue, 'ask', async (text, id) => {
    promptId = id;
    counts.prompts++;
    question = text;
    return new Promise((resolve, reject) => { answer = resolve; rejectPrompt = reject; });
  });
  t.mock.method(DockerWorker.prototype, 'start', async () => {
    counts.starts++;
    return { url: 'http://localhost:1234', password: 'fixture' };
  });
  const workspace = path.join(root, 'workspace');
  await mkdir(workspace);
  t.mock.method(DockerWorker.prototype, 'checkout', async () => ({ workspace }));
  t.mock.method(OpenCodeV2Backend.prototype, 'prepareTask', async () => {});
  t.mock.method(OpenCodeV2Backend.prototype, 'sessionUsage', async () => ({}));
  t.mock.method(OpenCodeV2Backend.prototype, 'runTurn', async () => {
    counts.turns++;
    return { outcome: 'succeeded' };
  });
  t.mock.method(DockerWorker.prototype, 'test', async () => {
    counts.checks++;
    return { status: 'completed', exitCode: 0, output: '' };
  });
  const tools = new OpenCodeSessionTools(config, {}, key, token);
  const status = async () => JSON.parse((await tools.handle('opencode_get_status',
    { task_id, opencode_token: token })).content[0].text).status;
  const [first, second, active] = await Promise.all([status(), status(), tools.activeTasks()]);
  if (['non-interactive', 'closed', 'moved'].includes(scenario)) {
    await delay(50);
    assert.equal(await status(), 'WAITING_FOR_APPROVAL');
    assert.deepEqual(counts, { prompts: 0, starts: 0, turns: 0, checks: 0 });
    return;
  }
  for (let i = 0; i < 100 && !answer && !counts.starts; i++) await delay(10);
  assert.deepEqual(counts, { prompts: 1, starts: 0, turns: 0, checks: 0 });
  assert.deepEqual([first, second, active], ['WAITING_FOR_APPROVAL', 'WAITING_FOR_APPROVAL', 1]);
  assert.ok(question.includes(path.basename(root).replace(token, '[REDACTED]')));
  assert.ok(!question.includes(token) && !question.includes('private request'));
  if (scenario === 'timeout') {
    for (let i = 0; i < 100 && !cancelled; i++) await delay(10);
    assert.ok(promptId);
    assert.equal(cancelled, promptId);
    assert.equal(await status(), 'WAITING_FOR_APPROVAL');
    assert.deepEqual(counts, { prompts: 1, starts: 0, turns: 0, checks: 0 });
    return;
  }
  answer('yes');
  for (let i = 0; i < 100 && await tools.activeTasks(); i++) await delay(10);
  assert.equal(await status(), 'COMPLETED');
  assert.deepEqual(counts, { prompts: 1, starts: 1, turns: 1, checks: 1 });
}

test('owned session operations validate before prompting and require fresh approval before effects', async (t) => {
  const { realpath } = await import('node:fs/promises');
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'lwa-guard-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = validateOpenCodeConfig({ enabled: true, dockerTasks: true, allowedDirectories: [root], dataDir: root });
  const key = 'KEYFIRST12';
  const store = new SessionStore(root, key, true);
  const session = { sessionId: 'ses_fixture', workingDir: root, createdAt: Date.now(), execution: 'docker',
    agent: 'build', model: null, status: 'active' };
  await store.save(session);
  const args = { session_id: session.sessionId, opencode_token: 'a'.repeat(43) };
  const tools = new OpenCodeSessionTools(config, {}, key, args.opencode_token);
  const calls = [];
  t.mock.method(tools, 'backend', async () => { calls.push('backend'); return null; });
  t.mock.method(tools, 'close', async () => calls.push('close'));
  t.mock.method(tools.tasks, 'submitVerification', async () => calls.push('verify'));
  t.mock.method(tools.tasks, 'submit', async () => calls.push('submit'));
  const request = async (name, input = {}, allow = false) => {
    const result = await tools.handle('opencode_' + name, { ...args, ...input }, async (dir, effect) => {
      calls.push([dir, effect]);
      return allow;
    });
    return JSON.parse(result.content[0].text);
  };
  assert.equal((await request('get_session', { opencode_token: 'bad' })).code, 'OPENCODE_UNAUTHORIZED');
  assert.equal((await request('get_usage', { session_id: 'ses_other' })).code, 'SESSION_NOT_FOUND');
  assert.equal((await request('run_tests')).code, 'TEST_EXECUTION_UNAVAILABLE');
  config.dockerTest = { image: 'local@sha256:' + '1'.repeat(64), command: ['test'] };
  assert.equal((await request('run_tests', { command: 'other' })).code, 'INVALID_STATE');
  assert.equal((await request('close_session', { mode: 'other' })).code, 'INVALID_STATE');
  assert.equal((await request('run_task', { description: 'task', budget: [] })).code, 'INVALID_STATE');
  await store.save({ ...session, status: 'closed' });
  assert.equal((await request('close_session')).closed, true);
  assert.equal((await request('get_usage')).session, null);
  assert.equal((await request('get_session')).session_id, session.sessionId);
  assert.equal((await request('run_tests')).code, 'SESSION_CLOSED');
  const operations = [
    ['get_session'], ['get_usage'], ['run_tests'], ['compact_context'], ['run_task', { description: 'task' }],
    ['close_session', {}, 'Archive this OpenCode session.'],
    ['close_session', { mode: 'delete' }, 'Delete this OpenCode session.'],
  ];
  await store.save({ ...session, workingDir: path.join(root, 'moved') });
  for (const [name, input] of operations) {
    assert.equal((await request(name, input)).code, 'DIRECTORY_NOT_ALLOWED');
  }
  assert.deepEqual(calls, []);
  await store.save(session);
  for (const [name, input, effect] of operations) {
    assert.equal((await request(name, input)).code, 'OPENCODE_PERMISSION_DENIED');
    assert.deepEqual(calls.splice(0), [[root, effect]]);
  }
  await request('get_usage', {}, true);
  assert.deepEqual(calls, [[root, undefined], 'backend']);

  calls.length = 0;
  tools.tasks.submit.mock.restore();
  t.mock.method(tools.tasks, 'kick', () => {});
  const pending = await tools.tasks.submit(session, 'work', 'build', null, 'existing');
  const errors = [];
  for (const name of ['compact_context', 'run_tests', 'close_session', 'run_task']) {
    errors.push((await request(name, name === 'run_task' ? { description: 'task' } : {})).code);
  }
  assert.deepEqual(errors, Array(4).fill('SESSION_BUSY'));
  assert.deepEqual(calls, []);
  const replay = await request('run_task', { description: 'work', idempotency_key: 'existing' }, true);
  assert.equal(replay.task_id, pending.task_id);
  assert.deepEqual(calls, [[root, undefined]]);
});

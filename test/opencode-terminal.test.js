import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SessionStore } from '../agent/dist/opencode/session-store.js';
import { DockerWorker } from '../agent/dist/opencode/docker-worker.js';
import { OpenCodeV2Backend } from '../agent/dist/opencode/backend/v2.js';
import { launchTerminal } from '../agent/dist/opencode/terminal.js';

test('provider setup fails before touching Docker without an interactive terminal', () => {
  const child = spawnSync(process.execPath, ['agent/dist/opencode/setup.js'], { encoding: 'utf8' });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /interactive terminal/);
});

test('provider setup checks ownership, approved workspace and live Docker session', async t => {
  const dataDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'setup project ')));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const config = { dataDir, enabled: true, dockerTasks: true, persistSessions: true,
    allowedDirectories: [dataDir], binaryPath: '/custom path/opencode' };
  const key = 'ABCDEFGHIJ';
  const store = new SessionStore(dataDir, key, true);
  const record = { sessionId: 'ses_test', workingDir: dataDir, createdAt: Date.now(), execution: 'docker', status: 'active' };
  const start = t.mock.method(DockerWorker.prototype, 'start', async () =>
    ({ url: 'http://127.0.0.1:4096', password: 'fixture-only', directory: '/workspace' }));
  let present = false;
  t.mock.method(OpenCodeV2Backend.prototype, 'hasSession', async (id, directory) =>
    present && id === record.sessionId && directory === '/workspace');
  const spawn = t.mock.fn(() => ({ status: 0 }));
  const run = () => launchTerminal(config, [dataDir, record.sessionId, key], spawn);
  await assert.rejects(run());
  for (const change of [{ status: 'closed' }, { execution: undefined }, { workingDir: path.dirname(dataDir) }]) {
    await store.save({ ...record, ...change });
    await assert.rejects(run());
  }
  await store.save(record);
  await assert.rejects(launchTerminal({ ...config, allowedDirectories: [] }, [dataDir, record.sessionId, key], spawn));
  assert.equal(start.mock.callCount(), 0);
  await assert.rejects(run());
  assert.equal(spawn.mock.callCount(), 0);
  present = true;
  assert.equal(await run(), 0);
  const [binary, args, options] = spawn.mock.calls[0].arguments;
  assert.equal(binary, config.binaryPath);
  assert.deepEqual(args, ['--server', 'http://127.0.0.1:4096', '--session', record.sessionId]);
  assert.equal(options.cwd, dataDir);
  assert.equal(options.env.OPENCODE_PASSWORD, 'fixture-only');
  assert.equal(options.stdio, 'inherit');
});

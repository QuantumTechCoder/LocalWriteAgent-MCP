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

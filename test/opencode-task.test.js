import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { TaskRunner } from '../agent/dist/opencode/task-runner.js';
import { validateOpenCodeConfig } from '../agent/dist/opencode/config.js';
import { redactOpenCode } from '../agent/dist/opencode/redact.js';
import { checkpointCheckout } from '../agent/dist/opencode/review.js';

async function state(runner, id, expected) {
  for (let i = 0; i < 100; i++) {
    const current = await runner.status(id);
    if (current.status === expected) return current;
    await delay(10);
  }
  assert.equal((await runner.status(id)).status, expected);
}

test('isolated task scheduling persists submissions, reuses keys, and releases queued work after abort', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'lwa-tasks-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const config = validateOpenCodeConfig({ dataDir });
  const session = { sessionId: 'ses_one', workingDir: dataDir };
  let interrupted = 0;
  const connector = async (sid) => ({
    stop: async () => {},
    backend: {
      prepareTask: async () => {},
      runTurn: async (_, __, ___, signal, progress) => {
        await progress('tool', 'Bearer fixture-private-token');
        if (sid === 'ses_one') await delay(60_000, undefined, { signal });
        return { outcome: 'succeeded', summary: 'done' };
      },
      interrupt: async () => { interrupted++; },
    },
  });
  const runner = new TaskRunner(config, 'OWNERA1234', connector);
  const first = await runner.submit(session, 'work', 'build', null, 'same');
  assert.equal(first.status, 'PENDING');
  assert.equal((await runner.submit(session, 'work', 'build', null, 'same')).task_id, first.task_id);
  await assert.rejects(runner.submit(session, 'another', 'build', null), { code: 'SESSION_BUSY' });
  const second = await runner.submit({ ...session, sessionId: 'ses_two' }, 'queued', 'build', null);
  assert.equal((await runner.status(second.task_id)).status, 'PENDING');
  const stranger = new TaskRunner(config, 'OWNERB1234', connector);
  await assert.rejects(stranger.status(first.task_id), { code: 'TASK_NOT_FOUND' });
  await runner.abort(first.task_id);
  await state(runner, first.task_id, 'CANCELLED');
  await state(runner, second.task_id, 'COMPLETED');
  assert.equal(interrupted, 1);
  assert.equal((await runner.progress(second.task_id, 0, 10)).items[0].text, '[REDACTED]');
  const restarted = new TaskRunner(config, 'OWNERA1234', connector);
  assert.equal((await restarted.status(second.task_id)).status, 'COMPLETED');
});

test('reported usage above the budget blocks dispatch without interrupting an existing execution', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'lwa-budget-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let started = false;
  let interrupted = false;
  const runner = new TaskRunner(validateOpenCodeConfig({ dataDir }), 'OWNERA1234', async () => ({
    backend: {
      sessionUsage: async () => ({ total: 11, cost_usd: null }),
      prepareTask: async () => { started = true; },
      interrupt: async () => { interrupted = true; },
    },
    stop: async () => {},
  }));
  const task = await runner.submit({ sessionId: 'ses_one', workingDir: dataDir }, 'work', 'build', null,
    undefined, { maxTokens: 10, maxCost: null });
  const status = await state(runner, task.task_id, 'FAILED');
  assert.equal(status.error.code, 'BUDGET_EXCEEDED');
  assert.equal(started, false);
  assert.equal(interrupted, false);
});

test('OpenCode output redacts environment values and common credential formats', () => {
  const values = [
    'synthetic-environment-value', 'sk-abcd1234567890', 'ghp_abcd1234567890', 'AKIA1234567890ABCD',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nsynthetic\n-----END OPENSSH PRIVATE KEY-----',
    'Bearer synthetic-token', 'password=\"synthetic password\"',
  ];
  assert.equal(redactOpenCode(values.join('\n'), { FIXTURE: values[0] }), values.map(() => '[REDACTED]').join('\n'));
});

test('a restarted runner attaches to the recorded prompt without submitting it again', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'lwa-recover-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const key = 'OWNERA1234';
  const directory = path.join(dataDir, 'tasks', createHash('sha256').update(key).digest('hex'));
  await mkdir(directory, { recursive: true });
  const taskId = 't_' + '1'.repeat(32);
  const created = Date.now();
  const workspace = path.join(dataDir, 'workspace');
  const checkout = { workspace };
  await mkdir(workspace);
  await writeFile(path.join(workspace, 'example.txt'), 'before\n');
  await checkpointCheckout(checkout, taskId);
  await writeFile(path.join(workspace, 'example.txt'), 'after\n');
  await writeFile(path.join(directory, `${taskId}.json`), JSON.stringify({
    task_id: taskId, session_id: 'ses_existing', directory: dataDir, messageId: 'msg_existing',
    status: 'RUNNING', prompt: 'must not be sent again', agent: 'build', model: null, created, updated: created,
    history: [{ state: 'RUNNING', at: created }], progress: [],
  }));
  let reattached = false;
  const runner = new TaskRunner(validateOpenCodeConfig({ dataDir }), key, async () => ({
    backend: {
      recoverTurn: async (session, message) => {
        assert.equal(session, 'ses_existing');
        assert.equal(message, 'msg_existing');
        reattached = true;
        return { outcome: 'succeeded', summary: 'Recovered outcome' };
      },
      runTurn: async () => { assert.fail('A persisted running task must never resend its prompt'); },
      interrupt: async () => { assert.fail('A recovered completion must not be interrupted'); },
    },
    checkpoint: (id, recovering) => checkpointCheckout(checkout, id, recovering),
    test: async () => ({ status: 'completed', exitCode: 0, output: 'verified after restart' }),
    stop: async () => {},
  }), async () => 'approve');
  await runner.resume();
  await state(runner, taskId, 'COMPLETED');
  assert.equal(reattached, true);
  const result = await runner.result(taskId);
  assert.equal(result.summary, 'Recovered outcome');
  assert.deepEqual(result.changed_files, [{ path: 'example.txt', change: 'modified', additions: 1, deletions: 1 }]);
  assert.deepEqual(result.tests.commands.map((test) => test.exit_code), [0]);
  assert.match((await runner.diff(taskId, 0)).diff_text, /\+after/);
  assert.equal((await runner.logs(taskId, 0)).text, 'verified after restart');
});

test('manual verification runs the configured checks without submitting a model turn', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'lwa-checks-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const runner = new TaskRunner(validateOpenCodeConfig({ dataDir }), 'OWNERA1234', async () => ({
    backend: {
      prepareTask: async () => { assert.fail('Verification must not prepare a model turn'); },
      runTurn: async () => { assert.fail('Verification must not call a model'); },
      interrupt: async () => { assert.fail('Verification must not interrupt the agent'); },
    },
    test: async () => ({ status: 'completed', exitCode: 0, output: 'HTTP checks passed' }),
    stop: async () => {},
  }));
  const task = await runner.submitVerification({ sessionId: 'ses_one', workingDir: dataDir });
  assert.equal(task.status, 'PENDING');
  await state(runner, task.task_id, 'COMPLETED');
  const result = await runner.result(task.task_id);
  assert.deepEqual(result.changed_files, []);
  assert.equal(result.token_usage.task, null);
  assert.deepEqual(result.tests.commands.map((command) => command.exit_code), [0]);
  assert.equal((await runner.logs(task.task_id, 0)).text, 'HTTP checks passed');
});

test('restored tasks require separate decisions across reads, cancellation, queue wakes and restarts', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'lwa-approval-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const config = validateOpenCodeConfig({ dataDir });
  const key = 'OWNERA1234';
  const directory = path.join(dataDir, 'tasks', createHash('sha256').update(key).digest('hex'));
  await mkdir(directory, { recursive: true });
  const ids = [];
  for (const [index, extra] of [
    { status: 'PENDING' },
    { status: 'PENDING' },
    { status: 'PENDING' },
    { status: 'RUNNING', testStarted: true },
    { status: 'RUNNING', testStarted: true, tests: { status: 'completed', exitCode: 0, output: 'saved' } },
    { status: 'CANCELLED' },
    { status: 'COMPLETED' },
    { status: 'WAITING_FOR_APPROVAL', recoveryPhase: 'unknown' },
    { status: 'WAITING_FOR_APPROVAL' },
  ].entries()) {
    const task_id = 't_' + String(index).repeat(32);
    ids.push(task_id);
    const created = Date.now() + index;
    await writeFile(path.join(directory, task_id + '.json'), JSON.stringify({
      task_id, session_id: 'ses_' + index, directory: dataDir, kind: 'verification',
      created, updated: created, progress: [], history: [{ state: extra.status, at: created }], ...extra,
    }));
  }
  const starts = [];
  let checks = 0;
  const connect = async (session) => {
    starts.push(session);
    return { backend: {}, test: async () => {
      checks++;
      return { status: 'completed', exitCode: 0, output: 'new' };
    } };
  };
  const blocked = new TaskRunner(config, key, connect);
  const [waiting] = await Promise.all([blocked.status(ids[0]), blocked.activeCount(), blocked.resume()]);
  assert.equal(waiting.status, 'WAITING_FOR_APPROVAL');
  assert.match(waiting.pending_approvals[0], /interactive terminal/);
  assert.deepEqual(starts, []);
  for (const id of ids.slice(7)) {
    const [guidance] = (await blocked.status(id)).pending_approvals;
    assert.match(guidance, /cancel.*inspect.*new request/i);
    assert.doesNotMatch(guidance, /restart/i);
  }
  const decisions = new Map();
  const runner = new TaskRunner(config, key, connect, ({ task_id }, signal) => new Promise((resolve) => {
    assert.ok(!decisions.has(task_id));
    decisions.set(task_id, { resolve, signal });
  }));
  await Promise.all([runner.resume(), runner.status(ids[1]), runner.activeCount()]);
  assert.deepEqual([...decisions.keys()], ids.slice(0, 5));
  decisions.get(ids[0]).resolve('approve');
  decisions.get(ids[1]).resolve('deny');
  await runner.abort(ids[2]);
  assert.equal(decisions.get(ids[2]).signal.aborted, true);
  decisions.get(ids[2]).resolve('approve');
  decisions.get(ids[3]).resolve('defer');
  await state(runner, ids[0], 'COMPLETED');
  await state(runner, ids[1], 'CANCELLED');
  await state(runner, ids[2], 'CANCELLED');
  await state(runner, ids[3], 'WAITING_FOR_APPROVAL');
  await state(runner, ids[4], 'WAITING_FOR_APPROVAL');
  assert.deepEqual(starts, ['ses_0']);
  assert.equal(checks, 1);
  decisions.get(ids[4]).resolve('approve');
  await state(runner, ids[4], 'COMPLETED');
  assert.equal((await runner.logs(ids[4], 0)).text, 'saved');
  const prompts = [];
  const restarted = new TaskRunner(config, key, connect, async (task) => {
    prompts.push(task.task_id);
    return 'approve';
  });
  await restarted.resume();
  assert.equal((await state(restarted, ids[3], 'FAILED')).error.code, 'TEST_OUTCOME_UNKNOWN');
  assert.deepEqual(prompts, [ids[3]]);
  assert.deepEqual(starts, ['ses_0', 'ses_4', 'ses_3']);
  assert.equal(checks, 1);
});

import http from 'node:http';
import { OpenCodeSessionTools } from '../agent/dist/opencode/session-tools.js';

test('direct local OpenCode tasks run without Docker or Git when dockerTasks is false', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'lwa-direct-oc-')));
  const workspace = path.join(root, 'plain-folder');
  const dataDir = path.join(root, 'state');
  await mkdir(workspace);
  await mkdir(dataDir);
  t.after(() => rm(root, { recursive: true, force: true }));

  const password = 'test-direct-password';
  const sessionId = 'ses_direct123';
  const messageId = 'msg_direct123';
  let promptedDir = null;
  let promptedText = null;

  let capturedMsgId = messageId;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'GET' && url.pathname === '/api/agent') {
      res.end(JSON.stringify({ data: [{ id: 'build', mode: 'primary' }] }));
    } else if (req.method === 'POST' && url.pathname === '/api/session') {
      promptedDir = body?.directory ?? workspace;
      res.end(JSON.stringify({ data: { id: sessionId, location: { directory: workspace } } }));
    } else if (req.method === 'GET' && url.pathname === '/api/session/active') {
      res.end(JSON.stringify({ data: {} }));
    } else if (req.method === 'GET' && url.pathname === `/api/session/${sessionId}`) {
      res.end(JSON.stringify({ data: { id: sessionId, location: { directory: workspace } } }));
    } else if (req.method === 'PATCH' && url.pathname === `/api/session/${sessionId}`) {
      res.writeHead(204).end();
    } else if (req.method === 'POST' && url.pathname.endsWith('/agent')) {
      res.writeHead(204).end();
    } else if (req.method === 'POST' && url.pathname.includes('/prompt')) {
      promptedText = body?.text ?? '';
      if (body?.id) capturedMsgId = body.id;
      res.writeHead(204).end();
    } else if (req.method === 'GET' && url.pathname.endsWith('/message')) {
      res.end(JSON.stringify({ data: [
        { id: 'idle_1', type: 'idle', outcome: 'succeeded' },
        {
          id: 'asst_1', type: 'assistant',
          content: [{ type: 'text', text: '<final_report>{"summary":"direct edit done","acceptance_criteria":[],"warnings":[],"blockers":[],"next_actions":[]}</final_report>' }],
          tokens: { input: 10, output: 5 },
        },
        { id: capturedMsgId, type: 'user' },
      ] }));
    } else if (req.method === 'GET' && url.pathname.includes('/event')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'server.connected', data: {} })}\n\n`);
      setTimeout(() => {
        res.write(`data: ${JSON.stringify({ type: 'session.idle', data: { sessionID: sessionId } })}\n\n`);
      }, 30);
    } else {
      res.end(JSON.stringify({ data: {} }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const port = server.address().port;
  const config = validateOpenCodeConfig({
    enabled: true,
    dockerTasks: false,
    allowedDirectories: [workspace],
    dataDir,
  });
  const fakeManager = {
    ownedConnection: async () => ({
      url: `http://127.0.0.1:${port}`,
      password,
      projectConfigDisabled: true,
    }),
  };
  const token = 'a'.repeat(43);
  const tools = new OpenCodeSessionTools(config, fakeManager, 'TESTKEY123', token);
  const approve = async () => true;

  const created = await tools.handle('opencode_create_session', {
    opencode_token: token,
    working_dir: workspace,
  }, approve);
  assert.notEqual(created.isError, true, created.content[0].text);
  const { session_id } = JSON.parse(created.content[0].text);
  assert.equal(session_id, sessionId);

  const submitted = await tools.handle('opencode_run_task', {
    opencode_token: token,
    session_id,
    description: 'Edit file directly without Docker',
  }, approve);
  assert.notEqual(submitted.isError, true, submitted.content[0].text);
  const { task_id } = JSON.parse(submitted.content[0].text);

  for (let i = 0; i < 100; i++) {
    const st = await tools.handle('opencode_get_status', { opencode_token: token, task_id }, approve);
    const parsed = JSON.parse(st.content[0].text);
    if (parsed.status === 'COMPLETED' || parsed.status === 'FAILED') break;
    await delay(20);
  }
  const finalStatus = JSON.parse((await tools.handle('opencode_get_status', { opencode_token: token, task_id }, approve)).content[0].text);
  assert.equal(finalStatus.status, 'COMPLETED', JSON.stringify(finalStatus));
  assert.match(promptedText, /Work only in /);
  assert.ok(promptedDir);
});

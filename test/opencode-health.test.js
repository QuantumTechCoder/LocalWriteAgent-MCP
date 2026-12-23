import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadOpenCodeConfig, validateOpenCodeConfig } from '../agent/dist/opencode/config.js';
import { OpenCodeServerManager } from '../agent/dist/opencode/server-manager.js';

async function workspace(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lwa-opencode-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('OpenCode config defaults to disabled and validates an opt-in config', async (t) => {
  const dir = await workspace(t);
  const configPath = path.join(dir, 'config.json');
  assert.equal(loadOpenCodeConfig(configPath).enabled, false);
  assert.equal(validateOpenCodeConfig({ enabled: true }).enabled, false);
  assert.equal(validateOpenCodeConfig({ enabled: true, allowedDirectories: [dir] }).enabled, true);
  for (const serverUrl of ['https://example.com', 'http://127.0.0.1@evil.test', 'http://localhost/path']) {
    assert.throws(() => validateOpenCodeConfig({ serverUrl }), /serverUrl/);
  }
  assert.throws(() => validateOpenCodeConfig({ port: 65536 }), /port/);
  assert.throws(() => validateOpenCodeConfig({ approvalPolicy: 'allow' }), /approvalPolicy/);
  await writeFile(configPath, '{');
  assert.throws(() => loadOpenCodeConfig(configPath), /config.json/);
});

test('health distinguishes a missing binary and an unreachable server', async (t) => {
  const dir = await workspace(t);
  const manager = new OpenCodeServerManager(validateOpenCodeConfig({
    enabled: true, allowedDirectories: [dir], dataDir: dir, autoStart: false, binaryPath: path.join(dir, 'missing'),
  }));
  const health = await manager.health();
  assert.equal(health.installed, false);
  assert.equal(health.version, null);
  assert.equal(health.server.reachable, false);
});

test('health reuses an explicitly configured local server and never stops it', async (t) => {
  const server = createServer((request, response) => {
    assert.equal(request.url, '/api/info');
    assert.equal(request.headers.authorization, 'Basic ' + Buffer.from('opencode:fixture').toString('base64'));
    response.end(JSON.stringify({ version: '2.4.5', pid: process.pid, hostname: '127.0.0.1', urls: [] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const dir = await workspace(t);
  const manager = new OpenCodeServerManager(validateOpenCodeConfig({
    enabled: true, allowedDirectories: [dir], binaryPath: path.join(dir, 'missing'),
    serverUrl: `http://127.0.0.1:${server.address().port}`,
  }), 'fixture');
  const health = await manager.health();
  assert.equal(health.server.reachable, true);
  assert.equal(health.server.owned, false);
  await manager.stop();
  assert.equal(server.listening, true);
});

test('owned startup is single-flight, writes a record, and strips inherited credentials', async (t) => {
  const dir = await workspace(t);
  const fixture = path.join(dir, 'fake opencode.cjs');
  await writeFile(fixture, `
const http = require('node:http');
if (process.argv.includes('--version')) {
  console.log('opencode v2.4.5');
  process.exit(0);
}
if (process.env.LWA_TEST_CREDENTIAL || process.env.OPENCODE_DISABLE_PROJECT_CONFIG !== 'true') process.exit(2);
const server = http.createServer((req, res) => {
  const expected = 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_PASSWORD).toString('base64');
  if (req.headers.authorization !== expected) {
    res.writeHead(401).end();
    return;
  }
  res.end(JSON.stringify({version: '2.4.5', pid: process.pid, hostname: '127.0.0.1', urls: []}));
});
server.listen(0, '127.0.0.1', () => console.log('server listening on http://127.0.0.1:' + server.address().port));
`);
  const dataDir = path.join(dir, 'state');
  await mkdir(dataDir);
  process.env.LWA_TEST_CREDENTIAL = 'fixture secret';
  t.after(() => { delete process.env.LWA_TEST_CREDENTIAL; });
  const config = validateOpenCodeConfig({ enabled: true, allowedDirectories: [dir], binaryPath: process.execPath, dataDir });
  const manager = new OpenCodeServerManager(config, undefined, [fixture]);
  try {
    const [first, second] = await Promise.all([manager.health(), manager.health()]);
    assert.equal(first.installed, true);
    assert.equal(first.server.reachable, true);
    assert.equal(first.server.owned, true);
    assert.deepEqual(second.server, first.server);
    const owned = JSON.parse(await readFile(path.join(dataDir, 'owned-server.json'), 'utf8'));
    assert.equal(owned.url, first.server.url);
    assert.equal(owned.version, '2.4.5');
    assert.equal(owned.password, undefined);
    const next = new OpenCodeServerManager(config, undefined, [fixture]);
    assert.deepEqual((await next.health()).server, first.server);
    await next.stop();
    assert.deepEqual((await manager.health()).server, first.server);
  } finally {
    await manager.stop();
  }
  const stopped = new OpenCodeServerManager({ ...config, autoStart: false }, undefined, [fixture]);
  assert.equal((await stopped.health()).server.reachable, false);
});

test('Docker Desktop accepts only local engine pipes and exact workspace mounts', async () => {
  const { isLocalDockerHost, matchesSource } = await import('../agent/dist/opencode/docker-worker.js');
  for (const pipe of ['docker_engine', 'dockerDesktopLinuxEngine']) {
    assert.equal(isLocalDockerHost('npipe:////./pipe/' + pipe, 'win32'), true);
  }
  for (const host of ['npipe:////remote/pipe/docker_engine', 'npipe:////./pipe/other', 'tcp://localhost:2375']) {
    assert.equal(isLocalDockerHost(host, 'win32'), false);
    assert.equal(isLocalDockerHost(host, 'linux'), false);
  }
  assert.equal(isLocalDockerHost('unix:///var/run/docker.sock', 'linux'), true);
  const workspace = 'C:\\Users\\Test User\\project';
  for (const prefix of ['/host_mnt/', '/run/desktop/mnt/host/']) {
    const source = prefix + 'c/Users/Test User/project';
    assert.equal(matchesSource(source, workspace, 'win32'), true);
    assert.equal(matchesSource(source + '-other', workspace, 'win32'), false);
    assert.equal(matchesSource(source, workspace, 'linux'), false);
  }
});

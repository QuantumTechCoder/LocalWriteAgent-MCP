// Preload in a disposable home. Replace Docker and the UI with a line reader.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

// Windows shells can reset USERPROFILE. Bind the fixture before config captures homedir().
assert.ok(process.env.LWA_FIXTURE_HOME, 'Missing disposable terminal home');
os.homedir = () => process.env.LWA_FIXTURE_HOME;
const [project, id, key] = process.argv.slice(2);
assert.ok(project && path.resolve(project) === path.join(os.homedir(), 'My Project'), 'Shell changed the project path');
assert.ok(id === 'ses_demo' && key === 'ABCDEFGHIJ', 'Shell changed the session arguments');
const { DockerWorker } = await import('../agent/dist/opencode/docker-worker.js');
const { OpenCodeV2Backend } = await import('../agent/dist/opencode/backend/v2.js');

DockerWorker.prototype.start = async () => ({
  url: 'http://127.0.0.1:4096', password: 'fixture', directory: '/workspace',
});
OpenCodeV2Backend.prototype.hasSession = async () => true;
const spawn = childProcess.spawnSync;
childProcess.spawnSync = (_binary, _args, options) => spawn(process.execPath, ['-e', `
  console.log('stdinTTY=' + process.stdin.isTTY);
  const input = require('node:readline').createInterface({ input: process.stdin });
  input.once('line', line => { console.log('received=' + line); input.close(); });
`], options);
syncBuiltinESMExports();

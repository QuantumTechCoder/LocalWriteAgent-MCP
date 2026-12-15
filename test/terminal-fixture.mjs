// Preload in a disposable home. Replace Docker and the UI with a line reader.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { DockerWorker } from '../agent/dist/opencode/docker-worker.js';
import { OpenCodeV2Backend } from '../agent/dist/opencode/backend/v2.js';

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

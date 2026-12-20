import { spawnSync } from 'node:child_process';
import { isValidSessionKey } from '../keygen.js';
import { OpenCodeV2Backend } from './backend/v2.js';
import type { OpenCodeConfig } from './config.js';
import { DockerWorker } from './docker-worker.js';
import { SessionStore } from './session-store.js';
import { resolveWorkspace } from './workspace-guard.js';

export async function launchTerminal(config: OpenCodeConfig, args: string[], spawn = spawnSync) {
  const [project, id, key] = args;
  if (args.length !== 3 || !key || !isValidSessionKey(key) ||
      !config.enabled || !config.dockerTasks || !config.persistSessions) {
    throw new Error('Invalid setup arguments or configuration');
  }
  const directory = await resolveWorkspace(project, config.allowedDirectories);
  const session = await new SessionStore(config.dataDir, key, true).get(id);
  if (session?.status !== 'active' || session.execution !== 'docker' || session.workingDir !== directory) {
    throw new Error('Active Docker session not found');
  }
  const worker = await new DockerWorker(config.dataDir, session.sessionId).start(directory);
  // OpenCode --session can create a missing ID. Check the live worker first.
  const backend = new OpenCodeV2Backend(worker.url, worker.password);
  if (!await backend.hasSession(session.sessionId, worker.directory)) throw new Error('Worker session missing');

  const { LOCALWRITEAGENT_OPENCODE_TOKEN, ...env } = process.env;
  const result = spawn(config.binaryPath ?? 'opencode', ['--server', worker.url, '--session', session.sessionId], {
    cwd: directory, stdio: 'inherit', env: { ...env, OPENCODE_PASSWORD: worker.password },
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

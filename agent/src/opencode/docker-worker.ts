import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { prepareCheckout } from './checkout.js';
import { validateTree } from './review.js';

export interface DockerTestResult {
  status: 'completed' | 'failed' | 'unavailable';
  exitCode: number;
  output: string;
}

const exec = promisify(execFile);
const image = 'ghcr.io/anomalyco/opencode@sha256:43f16071bfdb76c734c30d9b93d56cbfd6702846f821ac28ada5d2dc386ba15a';
const workerDirectory = '/workspace';
const port = '4096/tcp';

function containerUser(): string {
  // Docker Desktop maps Windows bind mounts into a Linux VM.
  if (process.platform === 'win32') return '1000:1000';
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  if (!uid || gid === undefined) throw new Error('Docker execution requires a non-root local user.');
  return `${uid}:${gid}`;
}

function dockerEnv() {
  const { PATH, HOME, USERPROFILE, SystemRoot } = process.env;
  return { PATH, HOME, USERPROFILE, SystemRoot };
}

export function isLocalDockerHost(host: string, platform = process.platform): boolean {
  if (platform === 'win32') {
    return host === 'npipe:////./pipe/docker_engine' || host === 'npipe:////./pipe/dockerDesktopLinuxEngine';
  }
  return /^unix:\/\/\/[^\r\n]+$/.test(host);
}

export function matchesSource(source: string, expected: string, platform = process.platform): boolean {
  if (source === expected) return true;
  if (platform !== 'win32' || !/^[A-Za-z]:\\/.test(expected)) return false;
  const drivePath = expected.charAt(0).toLowerCase() + expected.slice(2).replaceAll('\\', '/');
  return source === '/run/desktop/mnt/host/' + drivePath || source === '/host_mnt/' + drivePath;
}

const workerConfig = {
  update: 'disable',
  snapshots: false,
  formatter: false,
  lsp: false,
  agents: {
    'lwa-review': { mode: 'primary', description: 'Review staged code without editing.', system: 'Review correctness and risks. Do not edit files.' },
    'lwa-general': { mode: 'primary', description: 'Perform general coding work in the staged workspace.' },
  },
  policies: [
    { action: 'plugin.use', resource: '*', effect: 'deny' },
    { action: 'mcp.use', resource: '*', effect: 'deny' },
    { action: 'skill.use', resource: '*', effect: 'deny' },
    { action: 'experimental.server.pair', resource: '*', effect: 'deny' },
    { action: 'tool.use', resource: '*', effect: 'deny' },
    ...['read', 'glob', 'grep', 'edit'].map((action) => ({
      action: 'tool.use', resource: `${action}:*`, effect: 'allow',
    })),
    ...['read', 'edit'].flatMap((action) =>
      ['*.env*', '*.key', '*.pem', '*id_rsa*', '*id_ed25519*', '*/.ssh/*', '*/.aws/*', '*.npmrc', '*.netrc']
        .map((resource) => ({ action: 'tool.use', resource: `${action}:${resource}`, effect: 'deny' }))),
    { action: 'tool.use', resource: 'read:*.env.example', effect: 'allow' },
  ],
};

interface ContainerInfo {
  Config: { Image: string; User: string; Labels: Record<string, string>; Env: string[] };
  HostConfig: { ReadonlyRootfs: boolean; Privileged: boolean; CapDrop: string[]; SecurityOpt: string[] };
  State: { Running: boolean };
  Mounts: Array<{ Type: string; Source: string; Destination: string; RW: boolean }>;
  NetworkSettings: { Ports: Record<string, Array<{ HostIp: string; HostPort: string }> | null> };
}

export class DockerWorker {
  private readonly directory: string;
  private readonly name: string;
  private readonly owner: string;

  constructor(dataDir: string, sessionId: string) {
    this.owner = createHash('sha256').update(dataDir).update('\0').update(sessionId).digest('hex');
    this.name = `lwa-opencode-${this.owner.slice(0, 24)}`;
    this.directory = path.join(dataDir, 'docker', this.owner);
  }

  async start(source: string) {
    const user = containerUser();
    const { workspace, commit } = await this.checkout(source);
    const state = path.join(this.directory, 'state');
    if (workspace.includes(',') || state.includes(',')) throw new Error('Docker workspace paths cannot contain commas.');
    await mkdir(state, { mode: 0o700, recursive: true });
    const password = await this.password();
    const dockerHost = await this.localContext();
    const prior = await this.inspect(dockerHost);
    if (prior) {
      this.verify(prior, user, workspace, state);
      if (!prior.State.Running) await this.docker(['start', this.name], dockerHost);
    } else {
      await this.docker([
        'run', '--detach', '--pull=never', '--name', this.name, '--label', `localwriteagent.owner=${this.owner}`,
        '--user', user, '--workdir', workerDirectory,
        '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--pids-limit', '128', '--memory', '1536m', '--cpus', '2',
        '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,size=128m',
        '--mount', `type=bind,source=${workspace},target=${workerDirectory}`,
        '--mount', `type=bind,source=${state},target=/state`,
        '--publish', '127.0.0.1::4096',
        '--env', 'HOME=/state', '--env', 'XDG_CONFIG_HOME=/state/config',
        '--env', 'XDG_DATA_HOME=/state/data', '--env', 'XDG_STATE_HOME=/state/state',
        '--env', 'XDG_CACHE_HOME=/state/cache', '--env', 'OPENCODE_DISABLE_PROJECT_CONFIG=true',
        '--env', 'OPENCODE_CONFIG_CONTENT', '--env', 'OPENCODE_PASSWORD',
        image, 'serve', '--hostname', '0.0.0.0', '--port', '4096',
      ], dockerHost, { OPENCODE_CONFIG_CONTENT: JSON.stringify(workerConfig), OPENCODE_PASSWORD: password });
    }

    const info = await this.inspect(dockerHost);
    if (!info) throw new Error('The managed Docker worker is unavailable.');
    this.verify(info, user, workspace, state);
    const bindings = info.NetworkSettings.Ports[port];
    const binding = bindings?.[0];
    if (bindings?.length !== 1 || !binding || binding.HostIp !== '127.0.0.1' ||
        !/^\d{1,5}$/.test(binding.HostPort)) throw new Error('Docker did not publish to loopback.');
    const url = `http://127.0.0.1:${binding.HostPort}`;
    const auth = 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64');
    for (let attempt = 0; attempt < 20; attempt++) {
      const version = await fetch(`${url}/api/info`, {
        headers: { Authorization: auth }, redirect: 'error', signal: AbortSignal.timeout(500),
      }).then(async (reply) => reply.ok ? (await reply.json() as { version: string }).version : null).catch(() => null);
      if (version === '2.4.5') return { url, password, directory: workerDirectory, workspace, commit };
      await delay(250);
    }
    throw new Error('The isolated OpenCode server did not become ready.');
  }

  async checkout(source: string) {
    return await prepareCheckout(source, path.join(this.directory, 'checkout'));
  }

  async test(source: string, settings: { image: string; command: string[] }, signal: AbortSignal): Promise<DockerTestResult> {
    const host = await this.localContext();
    const user = containerUser();
    const stage = await this.checkout(source);
    await validateTree(stage.workspace);
    const temporary = await mkdtemp(path.join(this.directory, '.test-'));
    const name = `${this.name}-test-${randomBytes(6).toString('hex')}`;
    const label = `localwriteagent.test=${name}`;
    const [command, ...args] = settings.command;
    if (!command || temporary.includes(',')) throw new Error('Invalid Docker test settings.');
    try {
      await cp(stage.workspace, temporary, { recursive: true });
      await validateTree(temporary);
      signal.throwIfAborted();
      try {
        const { stdout, stderr } = await exec('docker', ['--host', host,
          'run', '--rm', '--pull=never', '--name', name, '--label', label,
          '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
          '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m',
          '--memory', '1536m', '--pids-limit', '128', '--cpus', '2',
          '--user', user, '--env', 'HOME=/tmp', '--workdir', workerDirectory,
          '--mount', `type=bind,source=${temporary},target=${workerDirectory}`,
          '--entrypoint', command, settings.image, ...args,
        ], { signal, maxBuffer: 256 * 1024, env: dockerEnv() });
        return { status: 'completed', exitCode: 0, output: stdout + stderr };
      } catch (error) {
        if (signal.aborted) {
          await this.stopTest(host, name, label);
          throw error;
        }
        const failed = error as { code?: number; stdout?: string; stderr?: string };
        if (typeof failed.code !== 'number') {
          await this.stopTest(host, name, label);
          throw error;
        }
        const status = [125, 126, 127].includes(failed.code) ? 'unavailable' : 'failed';
        return { status, exitCode: failed.code, output: (failed.stdout ?? '') + (failed.stderr ?? '') };
      }
    } finally {
      await rm(temporary, { force: true, recursive: true });
    }
  }

  private async stopTest(host: string, name: string, label: string): Promise<void> {
    const matches = (await this.docker(['container', 'ls', '-q', '--filter', `label=${label}`], host)).trim();
    if (/^[a-f0-9]{12,64}$/.test(matches)) await this.docker(['stop', '--time', '2', name], host);
  }

  async stop(): Promise<void> {
    const host = await this.localContext();
    const info = await this.inspect(host);
    if (info?.Config.Labels['localwriteagent.owner'] !== this.owner || info.Config.Image !== image) return;
    if (info.State.Running) await this.docker(['stop', '--time', '3', this.name], host);
  }

  private async password(): Promise<string> {
    const filename = path.join(this.directory, 'worker.key');
    const password = randomBytes(32).toString('base64url');
    try {
      await writeFile(filename, password, { mode: 0o600, flag: 'wx' });
      return password;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = await readFile(filename, 'utf8');
      if (!/^[A-Za-z0-9_-]{43}$/.test(existing)) throw new Error('Invalid Docker worker credential.');
      return existing;
    }
  }

  private async localContext(): Promise<string> {
    const host = (await this.docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])).trim();
    if (!isLocalDockerHost(host)) throw new Error('Docker execution requires a local Docker socket or Docker Desktop pipe.');
    return host;
  }

  private async inspect(host: string): Promise<ContainerInfo | null> {
    try {
      const data = await this.docker(['container', 'inspect', this.name], host);
      return (JSON.parse(data) as ContainerInfo[])[0] ?? null;
    } catch (error) {
      if (/No such (object|container)/.test(String((error as { stderr?: string }).stderr))) return null;
      throw error;
    }
  }

  private verify(info: ContainerInfo, user: string, workspace: string, state: string): void {
    const mounts = info.Mounts;
    if (info.Config.Image !== image || info.Config.User !== user ||
        info.Config.Labels['localwriteagent.owner'] !== this.owner ||
        !info.Config.Env.includes('OPENCODE_DISABLE_PROJECT_CONFIG=true') ||
        !info.Config.Env.includes(`OPENCODE_CONFIG_CONTENT=${JSON.stringify(workerConfig)}`) ||
        !info.HostConfig.ReadonlyRootfs || info.HostConfig.Privileged ||
        !info.HostConfig.CapDrop.includes('ALL') || !info.HostConfig.SecurityOpt.some((option) =>
          option.startsWith('no-new-privileges')) ||
        mounts.length !== 2 ||
        !mounts.some((mount) => mount.Type === 'bind' && matchesSource(mount.Source, workspace) && mount.Destination === workerDirectory) ||
        !mounts.some((mount) => mount.Type === 'bind' && matchesSource(mount.Source, state) && mount.Destination === '/state')) {
      throw new Error('Docker worker configuration did not match the managed profile.');
    }
  }

  private async docker(args: string[], host?: string, extra: NodeJS.ProcessEnv = {}): Promise<string> {
    const { stdout } = await exec('docker', host ? ['--host', host, ...args] : args, {
      timeout: 15_000, maxBuffer: 1024 * 1024,
      env: { ...dockerEnv(), ...extra },
    });
    return stdout;
  }
}

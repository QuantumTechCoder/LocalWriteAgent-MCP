import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { loopbackUrl, type OpenCodeConfig } from './config.js';

const exec = promisify(execFile);

interface ServerEndpoint {
  url: string;
  password?: string;
  owned: boolean;
}

interface OwnedServer extends ServerEndpoint {
  pid: number;
  version: string;
  startedAt: string;
  password: string;
  owned: true;
  projectConfigDisabled?: true;
}

type OwnedRecord = Omit<OwnedServer, 'password'>;

interface ServerInfo {
  version: string;
  pid: number;
}

export class OpenCodeServerManager {
  private readonly binary: string;
  private readonly recordPath: string;
  private readonly passwordPath: string;
  private readonly lockPath: string;
  private child?: ChildProcess;
  private ownedPid?: number;
  private externalOverride?: { url: string; password: string };
  private pending?: ReturnType<OpenCodeServerManager['resolveEndpoint']>;
  private stopping = false;

  constructor(private readonly config: OpenCodeConfig,
    private readonly externalPassword = process.env.LOCALWRITEAGENT_OPENCODE_PASSWORD,
    private readonly binaryArgs: readonly string[] = []) {
    this.binary = config.binaryPath === null ? 'opencode' : path.resolve(config.binaryPath);
    this.recordPath = path.join(config.dataDir, 'owned-server.json');
    this.passwordPath = path.join(config.dataDir, 'owned-server.key');
    this.lockPath = path.join(config.dataDir, 'startup.lock');
  }

  async health() {
    const version = this.config.enabled ? await this.detectInstall() : null;
    const server = this.config.enabled ? await this.ensure(version) : null;
    return {
      enabled: this.config.enabled,
      installed: version !== null,
      version: server?.info.version ?? version,
      server: {
        url: server?.endpoint.url ?? this.config.serverUrl,
        owned: server?.endpoint.owned ?? false,
        reachable: server !== null,
      },
      active_tasks: 0,
    };
  }

  async detectInstall(): Promise<string | null> {
    const useShell = process.platform === 'win32' && this.binaryArgs.length === 0;
    try {
      const { stdout } = await exec(this.binary, [...this.binaryArgs, '--version'], {
        timeout: 15_000, windowsHide: true, env: this.processEnv(), shell: useShell,
      });
      return stdout.trim().match(/^(?:opencode\s+)?v?(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)$/)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  async ownedConnection(): Promise<{ url: string; password: string; projectConfigDisabled: boolean } | null> {
    if (!this.config.enabled) return null;
    if (this.externalOverride) {
      const info = await this.probe({ ...this.externalOverride, owned: false });
      if (!info || info.version !== '2.4.5') return null;
      return { url: this.externalOverride.url, password: this.externalOverride.password, projectConfigDisabled: true };
    }
    if (this.config.serverUrl) return null;
    const server = await this.ensure(await this.detectInstall());
    const endpoint = server?.endpoint;
    if (!server || !endpoint?.owned || !endpoint.password || server.info.version !== '2.4.5') return null;
    return {
      url: endpoint.url, password: endpoint.password,
      projectConfigDisabled: (endpoint as OwnedServer).projectConfigDisabled === true,
    };
  }

  private async isListening(url: string): Promise<boolean> {
    try {
      const response = await fetch(`${url}/api/info`, { redirect: 'error', signal: AbortSignal.timeout(1_200) });
      return response.status === 200 || response.status === 401;
    } catch {
      return false;
    }
  }

  private async readServicePort(): Promise<number | null> {
    try {
      const servicePath = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'opencode', 'service.json');
      const parsed = JSON.parse(await readFile(servicePath, 'utf8')) as { port?: unknown };
      return typeof parsed.port === 'number' && Number.isSafeInteger(parsed.port) ? parsed.port : null;
    } catch {
      return null;
    }
  }

  private async findRunningOpenCodePids(): Promise<number[]> {
    try {
      if (process.platform === 'win32') {
        const { stdout } = await exec('powershell', [
          '-NoProfile', '-Command',
          'Get-CimInstance Win32_Process -Filter "Name like \'opencode%\'" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress',
        ], { timeout: 4_000, windowsHide: true });
        const trimmed = stdout.trim();
        if (!trimmed) return [];
        const raw = JSON.parse(trimmed) as { ProcessId?: number; CommandLine?: string } | Array<{ ProcessId?: number; CommandLine?: string }>;
        const list = Array.isArray(raw) ? raw : [raw];
        return list
          .filter((p) => typeof p.ProcessId === 'number' && p.ProcessId > 0 && p.ProcessId !== process.pid &&
            (!p.CommandLine || /\b(serve|service)\b/i.test(p.CommandLine)))
          .map((p) => p.ProcessId as number);
      }
      const { stdout } = await exec('ps', ['-eo', 'pid=,args='], { timeout: 3_000 });
      return stdout.split('\n')
        .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
        .filter((m): m is RegExpMatchArray => Boolean(m && m[2] && /\bopencode\b.*\b(serve|service)\b/i.test(m[2])))
        .map((m) => Number(m[1]))
        .filter((pid) => Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid);
    } catch {
      return [];
    }
  }

  async detectExistingServer(): Promise<{ url: string | null; pids: number[] } | null> {
    if (!this.config.enabled) return null;
    const pids = new Set<number>(await this.findRunningOpenCodePids());
    const owned = await this.readOwned().catch(() => null);
    if (owned && this.isAlive(owned.pid)) pids.add(owned.pid);

    const candidates: string[] = [];
    if (this.config.serverUrl) candidates.push(this.config.serverUrl);
    if (owned?.url) candidates.push(owned.url);
    const servicePort = await this.readServicePort();
    if (servicePort) candidates.push(`http://127.0.0.1:${servicePort}`);
    candidates.push('http://127.0.0.1:4096');

    let detectedUrl: string | null = null;
    for (const candidate of [...new Set(candidates)]) {
      if (await this.isListening(candidate)) {
        detectedUrl = candidate;
        break;
      }
    }
    if (pids.size === 0 && !detectedUrl) return null;
    return { url: detectedUrl, pids: [...pids] };
  }

  async killExistingServer(existing: { pids: number[] }): Promise<void> {
    for (const pid of existing.pids) {
      if (!this.isAlive(pid)) continue;
      if (process.platform === 'win32') {
        await exec('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 4_000, windowsHide: true }).catch(() => {});
      } else {
        try { process.kill(pid, 'SIGTERM'); } catch { /* ignore */ }
      }
    }
    await unlink(this.recordPath).catch(() => {});
    await unlink(this.passwordPath).catch(() => {});
    await delay(300);
  }

  async useExternalServer(url: string, password: string): Promise<boolean> {
    const normalized = loopbackUrl(url.trim().replace(/\/+$/, ''));
    const info = await this.probe({ url: normalized, password, owned: false });
    if (!info) return false;
    this.externalOverride = { url: normalized, password };
    return true;
  }

  private ensure(version: string | null) {
    if (this.stopping) return Promise.resolve(null);
    this.pending ??= this.resolveEndpoint(version).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async probe(endpoint: ServerEndpoint): Promise<ServerInfo | null> {
    try {
      const headers: Record<string, string> = {};
      if (endpoint.password) {
        headers.Authorization = 'Basic ' + Buffer.from(`opencode:${endpoint.password}`).toString('base64');
      }
      const response = await fetch(`${endpoint.url}/api/info`, {
        headers, redirect: 'error', signal: AbortSignal.timeout(2_000),
      });
      if (!response.ok) return null;
      const info = await response.json() as ServerInfo & { urls?: unknown };
      if (typeof info.version !== 'string' || !/^2\.\d+\.\d+/.test(info.version) ||
          !Number.isSafeInteger(info.pid) || info.pid < 1 || !Array.isArray(info.urls)) return null;
      return info;
    } catch {
      return null;
    }
  }

  private async readOwned(): Promise<OwnedServer | null> {
    let saved: OwnedRecord;
    try {
      saved = JSON.parse(await readFile(this.recordPath, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    const password = await readFile(this.passwordPath, 'utf8');
    if (!saved || saved.owned !== true || !Number.isSafeInteger(saved.pid) || saved.pid < 1 ||
      !/^[A-Za-z0-9_-]{43}$/.test(password) ||
      typeof saved.version !== 'string' || typeof saved.url !== 'string' ||
      !saved.url.startsWith('http://127.0.0.1:') || loopbackUrl(saved.url) !== saved.url) {
      throw new Error('Invalid OpenCode owned server record');
    }
    return { ...saved, password };
  }

  private async resolveEndpoint(version: string | null) {
    if (this.externalOverride) {
      const endpoint = { url: this.externalOverride.url, password: this.externalOverride.password, owned: false };
      const info = await this.probe(endpoint);
      return info ? { endpoint, info } : null;
    }
    if (this.config.serverUrl) {
      const endpoint = { url: this.config.serverUrl, password: this.externalPassword, owned: false };
      const info = await this.probe(endpoint);
      return info ? { endpoint, info } : null;
    }
    const existing = await this.readOwned();
    if (existing) {
      const info = await this.probe(existing);
      if (info?.pid === existing.pid && info.version === existing.version) return { endpoint: existing, info };
      if (this.isAlive(existing.pid)) return null;
    }
    if (!this.config.autoStart || !version?.startsWith('2.')) return null;

    await mkdir(this.config.dataDir, { recursive: true, mode: 0o700 });
    let lock;
    try {
      lock = await open(this.lockPath, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null;
      throw error;
    }
    try {
      // The previous lock holder might have started a server between the read and open.
      const owner = await this.readOwned();
      if (owner && this.isAlive(owner.pid)) {
        const info = await this.probe(owner);
        return info?.pid === owner.pid && info.version === owner.version ? { endpoint: owner, info } : null;
      }
      const endpoint = await this.start();
      return endpoint ? { endpoint, info: { pid: endpoint.pid, version: endpoint.version } } : null;
    } finally {
      await lock.close();
      await unlink(this.lockPath);
    }
  }

  private isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  }

  private processEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    // No provider credentials are needed for health. Passing them requires subprocess isolation.
    for (const key of ['PATH', 'USER', 'SHELL', 'LANG', 'TERM', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot']) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    return env;
  }

  private async syncUserOpenCodeFiles(home: string): Promise<void> {
    const userHome = os.homedir();
    const srcData = path.join(process.env.XDG_DATA_HOME || path.join(userHome, '.local', 'share'), 'opencode');
    const srcConfig = path.join(process.env.XDG_CONFIG_HOME || path.join(userHome, '.config'), 'opencode');
    const srcCache = path.join(process.env.XDG_CACHE_HOME || path.join(userHome, '.cache'), 'opencode');
    const copies: Array<[string, string, number?]> = [
      [path.join(srcData, 'auth.json'), path.join(home, 'data', 'opencode', 'auth.json'), 0o600],
      [path.join(srcConfig, 'opencode.json'), path.join(home, 'config', 'opencode', 'opencode.json')],
      [path.join(srcConfig, 'opencode.jsonc'), path.join(home, 'config', 'opencode', 'opencode.jsonc')],
      [path.join(srcCache, 'models.json'), path.join(home, 'cache', 'opencode', 'models.json')],
    ];
    for (const [src, dest, mode] of copies) {
      try {
        const srcStat = await stat(src);
        const destStat = await stat(dest).catch(() => null);
        if (destStat && destStat.mtimeMs >= srcStat.mtimeMs) continue;
        await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
        await copyFile(src, dest);
        if (mode !== undefined) {
          await writeFile(dest, await readFile(dest), { mode });
        }
      } catch {
        // Missing or unreadable optional user files are ignored.
      }
    }
  }

  private async start(): Promise<OwnedServer | null> {
    const home = path.join(this.config.dataDir, 'server-home');
    await mkdir(home, { recursive: true, mode: 0o700 });
    await this.syncUserOpenCodeFiles(home);
    const env = this.processEnv();
    const password = randomBytes(32).toString('base64url');
    Object.assign(env, {
      OPENCODE_PASSWORD: password, OPENCODE_DISABLE_PROJECT_CONFIG: 'true', HOME: home, USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'),
      XDG_STATE_HOME: path.join(home, 'state'), XDG_CACHE_HOME: path.join(home, 'cache'),
    });
    const useShell = process.platform === 'win32' && this.binaryArgs.length === 0;
    const child = spawn(this.binary, [...this.binaryArgs, 'serve', '--hostname', '127.0.0.1', '--port', String(this.config.port ?? 0)], {
      cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: useShell,
    });
    this.child = child;
    child.stderr.resume();
    let url: string | undefined;
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (url) return;
      output = (output + chunk).slice(-4096);
      url = output.match(/server listening on (http:\/\/127\.0\.0\.1:\d+)\s/)?.[1];
    });
    let exited = false;
    child.once('error', () => { exited = true; });
    child.once('exit', () => { exited = true; });

    try {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && !exited && !this.stopping) {
        if (url && child.pid) {
          const endpoint = { url, password, owned: true } as const;
          const info = await this.probe(endpoint);
          if (info && (useShell ? this.isAlive(info.pid) : info.pid === child.pid)) {
            this.ownedPid = info.pid;
            const record: OwnedRecord = {
              url, owned: true, ...info, startedAt: new Date().toISOString(), projectConfigDisabled: true,
            };
            await this.writePrivateFile(this.passwordPath, password);
            await this.writePrivateFile(this.recordPath, JSON.stringify(record));
            return { ...record, password };
          }
        }
        await delay(100);
      }
    } catch (error) {
      child.kill();
      throw error;
    }
    if (!exited) child.kill();
    return null;
  }

  private async writePrivateFile(filename: string, content: string): Promise<void> {
    const temporary = `${filename}.${randomBytes(12).toString('hex')}.tmp`;
    await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
    try {
      await rename(temporary, filename);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.pending?.catch(() => {});
    const child = this.child;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit', { signal: AbortSignal.timeout(3_000) });
      child.kill();
      await exit.catch(() => {});
    }
    if (this.ownedPid && this.ownedPid !== child?.pid && this.isAlive(this.ownedPid)) {
      try {
        process.kill(this.ownedPid);
      } catch {
        // ignore if already exited
      }
    }
    // Retain the record; reuse or replacement checks liveness and authenticated identity.
  }
}

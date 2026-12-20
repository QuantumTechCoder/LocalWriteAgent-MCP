import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const localData = path.join(os.homedir(), '.localwriteagent');
const defaults = {
  enabled: false,
  dockerTasks: false,
  dockerTest: null as { image: string; command: string[]; auto?: boolean } | null,
  binaryPath: null as string | null,
  serverUrl: null as string | null,
  autoStart: true,
  port: null as number | null,
  defaultAgent: 'build',
  defaultProvider: null as string | null,
  defaultModel: null as string | null,
  allowedDirectories: [] as string[],
  maxConcurrentTasks: 2,
  queueWhenBusy: true,
  allowParallelReadOnly: false,
  taskTimeoutSec: 3600,
  staleFailAfterSec: 900,
  maxOutputChars: 8000,
  approvalPolicy: 'interactive' as 'interactive' | 'reject' | 'external',
  approvalTimeoutSec: 300,
  shellAllow: [] as string[],
  shellDeny: ['git push *', 'rm -rf *', 'sudo *', 'ssh *', 'scp *'],
  testCommandPatterns: ['test', 'pytest', 'jest', 'vitest', 'go test', 'cargo test', 'mvn test'],
  passEnv: [] as string[],
  persistSessions: true,
  dataDir: path.join(localData, 'opencode'),
  logLevel: 'info' as 'debug' | 'info' | 'warn' | 'error',
  budget: { maxTokensPerTask: null as number | null, maxCostUsdPerTask: null as number | null },
  requireSeparateToken: true,
  acknowledgeUnmanagedPermissions: false,
};

export type OpenCodeConfig = typeof defaults;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(name: string): never {
  throw new Error(`Invalid opencode.${name}`);
}

export function loopbackUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return invalid('serverUrl: expected an HTTP(S) loopback origin');
  }
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      url.port === '0') {
    return invalid('serverUrl: expected an HTTP(S) loopback origin');
  }
  // Avoid resolving a hostname through user-controlled networking configuration.
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return url.origin;
}

export function validateOpenCodeConfig(value: unknown): OpenCodeConfig {
  if (!object(value)) return invalid('config: expected an object');
  for (const [key, field] of Object.entries(value)) {
    if (!Object.hasOwn(defaults, key)) invalid(key);
    const fallback = defaults[key as keyof OpenCodeConfig];
    if (key === 'budget' || fallback === null) continue;
    if (Array.isArray(fallback)) {
      if (!Array.isArray(field) || !field.every((item) => typeof item === 'string' && item.trim())) invalid(key);
    } else if (typeof field !== typeof fallback ||
      (typeof field === 'string' && !field.trim()) ||
      (typeof field === 'number' && (!Number.isSafeInteger(field) || field < 1))) {
      invalid(key);
    }
  }
  const config = { ...defaults, ...value } as OpenCodeConfig;
  for (const key of ['binaryPath', 'serverUrl', 'defaultProvider', 'defaultModel'] as const) {
    const field = config[key];
    if (field !== null && (typeof field !== 'string' || !field.trim())) invalid(key);
  }
  if (config.serverUrl !== null) config.serverUrl = loopbackUrl(config.serverUrl);
  if (config.dockerTest !== null) {
    const test = config.dockerTest;
    if (!object(test) || Object.keys(test).some((key) => !['image', 'command', 'auto'].includes(key)) ||
        (test.auto !== undefined && typeof test.auto !== 'boolean') ||
        typeof test.image !== 'string' || !/^(?:[a-z0-9][a-z0-9.\/:_-]*@)?sha256:[a-f0-9]{64}$/.test(test.image) ||
        !Array.isArray(test.command) || test.command.length === 0 || test.command.length > 40 ||
        !test.command.every((arg) => typeof arg === 'string' && arg.length <= 2000 && !arg.includes('\0')) ||
        !test.command[0]) invalid('dockerTest: expected a digest-pinned local image and an executable argument array');
  }
  if (config.port !== null && (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)) invalid('port');
  if (!['interactive', 'reject', 'external'].includes(config.approvalPolicy)) invalid('approvalPolicy');
  if (!['debug', 'info', 'warn', 'error'].includes(config.logLevel)) invalid('logLevel');
  if (!config.allowedDirectories.every((dir) => path.isAbsolute(dir))) invalid('allowedDirectories: expected absolute paths');
  if (!config.passEnv.every((name) => /^[A-Z_][A-Z0-9_]*$/.test(name))) invalid('passEnv');
  if (!object(config.budget)) invalid('budget');
  const budget = { ...defaults.budget, ...config.budget };
  for (const [key, limit] of Object.entries(budget)) {
    if (!Object.hasOwn(defaults.budget, key) ||
        (limit !== null && (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0 ||
          (key === 'maxTokensPerTask' && !Number.isSafeInteger(limit))))) {
      invalid(`budget.${key}`);
    }
  }
  config.budget = budget;
  config.dataDir = path.resolve(config.dataDir.replace(/^~(?=[\\/])/, os.homedir()));
  config.enabled = config.enabled && config.allowedDirectories.length > 0;
  if (config.enabled && !config.requireSeparateToken) invalid('requireSeparateToken: required for OpenCode sessions and tasks');
  if (config.enabled && config.dockerTasks && !config.persistSessions) {
    invalid('persistSessions: required for local review of Docker changes');
  }
  return config;
}

export function loadOpenCodeConfig(filename = path.join(localData, 'config.json')): OpenCodeConfig {
  try {
    const data: unknown = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (!object(data)) throw new Error('Expected a JSON object');
    return validateOpenCodeConfig(Object.hasOwn(data, 'opencode') ? data.opencode : {});
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return validateOpenCodeConfig({});
    throw new Error(`Unable to load ${filename}: ${(error as Error).message}`);
  }
}

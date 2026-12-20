import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { isSensitivePath } from '../security/sensitive.js';

const exec = promisify(execFile);
const maxFileBytes = 8 * 1024 * 1024;
const maxCheckoutBytes = 96 * 1024 * 1024;

export interface StagedCheckout {
  source: string;
  commit: string;
  workspace: string;
  baseline: string;
}

export function isStagedPath(relative: string): boolean {
  const parts = relative.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || /[\\\u0000-\u001f\u007f]/.test(part) ||
    ['.git', '.opencode', '.ssh', '.aws', '.kube', '.docker', 'opencode.json', 'opencode.jsonc']
      .includes(part.toLowerCase()))) return false;
  return path.posix.basename(relative) === '.env.example' || !isSensitivePath(relative).isSensitive;
}

async function git(directory: string, args: string[]): Promise<Buffer> {
  // Use Git object reads only, with no user hooks, credential helpers, or ambient Git parameters.
  const { stdout } = await exec('git', ['-c', 'protocol.allow=never', ...args], {
    cwd: directory, encoding: 'buffer', timeout: 8_000, maxBuffer: maxFileBytes,
    env: {
      PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C',
    },
  });
  return stdout;
}

async function existingCheckout(source: string, stageDir: string): Promise<StagedCheckout | null> {
  try {
    const value: { source: string; commit: string } = JSON.parse(await readFile(path.join(stageDir, 'checkout.json'), 'utf8'));
    if (value.source !== source || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value.commit)) {
      throw new Error('Invalid isolated checkout record.');
    }
    return { ...value, workspace: path.join(stageDir, 'workspace'), baseline: path.join(stageDir, 'baseline') };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function prepareCheckout(source: string, stageDir: string): Promise<StagedCheckout> {
  const directory = await realpath(source);
  const existing = await existingCheckout(directory, stageDir);
  if (existing) return existing;
  const top = (await git(directory, ['rev-parse', '--show-toplevel'])).toString().trimEnd();
  if (path.normalize(top) !== directory) throw new Error('Docker execution requires the approved directory to be the Git repository root.');
  const commit = (await git(directory, ['rev-parse', '--verify', 'HEAD^{commit}'])).toString().trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('Invalid Git commit.');
  const tree = (await git(directory, ['ls-tree', '-rz', '--full-tree', commit])).toString('utf8');
  const parent = path.dirname(stageDir);
  await mkdir(parent, { mode: 0o700, recursive: true });
  const staging = await mkdtemp(path.join(parent, '.prepare-'));
  try {
    const workspace = path.join(staging, 'workspace');
    const baseline = path.join(staging, 'baseline');
    await mkdir(workspace, { mode: 0o700 });
    await mkdir(baseline, { mode: 0o700 });
    let bytes = 0;
    for (const entry of tree.split('\0')) {
      const match = /^(100644|100755) blob ([a-f0-9]{40}|[a-f0-9]{64})\t([\s\S]+)$/.exec(entry);
      const [, mode, blob, relative] = match ?? [];
      if (!blob || !relative || !isStagedPath(relative)) continue;
      const data = await git(directory, ['cat-file', 'blob', blob]);
      bytes += data.length;
      if (bytes > maxCheckoutBytes) throw new Error('Isolated checkout is too large.');
      for (const base of [workspace, baseline]) {
        const target = path.join(base, ...relative.split('/'));
        await mkdir(path.dirname(target), { mode: 0o700, recursive: true });
        await writeFile(target, data, { flag: 'wx', mode: mode === '100755' ? 0o700 : 0o600 });
      }
    }
    await writeFile(path.join(staging, 'checkout.json'), JSON.stringify({ source: directory, commit }), { flag: 'wx', mode: 0o600 });
    try {
      await rename(staging, stageDir);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
    const checkout = await existingCheckout(directory, stageDir);
    if (!checkout) throw new Error('Isolated checkout could not be created.');
    return checkout;
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}

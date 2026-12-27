import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { promptQueue } from '../prompt/interactive.js';
import { isStagedPath, type StagedCheckout } from './checkout.js';
import { redactOpenCode } from './redact.js';

const exec = promisify(execFile);
const maxPatch = 4 * 1024 * 1024;

function git(directory: string, args: string[]) {
  return exec('git', args, {
    cwd: directory, encoding: 'utf8', maxBuffer: maxPatch, timeout: 15_000,
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' },
  });
}

export async function validateTree(root: string, directory = ''): Promise<void> {
  for (const item of await readdir(path.join(root, directory), { withFileTypes: true })) {
    const relative = directory ? `${directory}/${item.name}` : item.name;
    if (!isStagedPath(relative)) throw new Error('Staged changes contain a protected path.');
    if (item.isDirectory()) {
      await validateTree(root, relative);
    } else if (!item.isFile() || (await lstat(path.join(root, relative))).nlink !== 1) {
      throw new Error('Staged changes contain an unsupported link or special file.');
    }
  }
}

export async function checkoutPatch(checkout: StagedCheckout): Promise<string> {
  await validateTree(checkout.workspace);
  const dir = path.dirname(checkout.workspace);
  let patch: string;
  try {
    const { stdout } = await git(dir, [
      'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-renames', '--binary', '--',
      path.relative(dir, checkout.baseline), path.basename(checkout.workspace),
    ]);
    patch = stdout;
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    if (failed.code !== 1 || typeof failed.stdout !== 'string' || failed.stderr) throw error;
    patch = failed.stdout;
  }
  if (/^(?:(?:new file|deleted file|old|new) mode (?:120000|160000)|GIT binary patch)$/m.test(patch) ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(patch)) {
    throw new Error('The staged patch contains binary, link, or undisplayable changes.');
  }
  return patch;
}

export interface TaskChanges {
  patch: string;
  files: { path: string; change: 'added' | 'deleted' | 'modified'; additions: number | null; deletions: number | null }[];
}

export async function checkpointCheckout(checkout: StagedCheckout, taskId = `t_${randomUUID().replaceAll('-', '')}`, recover = false) {
  if (!/^t_[a-f0-9]{32}$/.test(taskId)) throw new Error('Invalid task checkpoint ID.');
  const parent = path.dirname(checkout.workspace);
  const baseline = path.join(parent, `.task-${taskId}`);
  if (recover) {
    const entry = await lstat(baseline).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!entry) return undefined;
    if (!entry.isDirectory()) throw new Error('Invalid task checkpoint.');
  } else {
    await validateTree(checkout.workspace);
    const scratch = await mkdtemp(path.join(parent, '.task-prepare-'));
    try {
      await cp(checkout.workspace, scratch, { recursive: true });
      await validateTree(scratch);
      await rename(scratch, baseline);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  return {
    async finish(): Promise<TaskChanges> {
      const patch = await checkoutPatch({ ...checkout, baseline });
      if (!patch) return { patch: '', files: [] };
      const filename = path.join(parent, `.task-stat-${randomUUID()}.patch`);
      await writeFile(filename, patch, { mode: 0o600, flag: 'wx' });
      let stdout: string;
      try {
        ({ stdout } = await git(parent, ['apply', '--numstat', '-z', '-p2', '--', filename]));
      } finally {
        await unlink(filename);
      }
      const files: TaskChanges['files'] = [];
      for (const entry of stdout.split('\0').filter(Boolean)) {
        const [added, removed, relative] = entry.split('\t');
        if (!relative || !isStagedPath(relative)) throw new Error('Invalid task diff path.');
        const before = await lstat(path.join(baseline, relative)).catch(() => null);
        const after = await lstat(path.join(checkout.workspace, relative)).catch(() => null);
        files.push({
          path: relative,
          change: !before ? 'added' : !after ? 'deleted' : 'modified',
          additions: added === '-' ? null : Number(added), deletions: removed === '-' ? null : Number(removed),
        });
      }
      return { patch, files };
    },
    dispose: () => rm(baseline, { recursive: true, force: true }),
  };
}

async function fileSha256(filePath: string): Promise<string | null> {
  try {
    return createHash('sha256').update(await readFile(filePath)).digest('hex');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function verifyHeadUnchanged(checkout: StagedCheckout, liveRoot: string): Promise<void> {
  const { stdout: headOut } = await git(liveRoot, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (headOut.trim() !== checkout.commit) {
    throw new Error('Repository HEAD changed since the OpenCode snapshot was taken. Review aborted to protect newer commits.');
  }
}

async function touchedPatchPaths(checkout: StagedCheckout, patchPath: string): Promise<string[]> {
  const { stdout: numstat } = await git(path.dirname(checkout.workspace), ['apply', '--numstat', '-z', '-p2', '--', patchPath]);
  const paths: string[] = [];
  for (const entry of numstat.split('\0').filter(Boolean)) {
    const [, , relative] = entry.split('\t');
    if (!relative || !isStagedPath(relative)) throw new Error('Invalid task diff path.');
    paths.push(relative);
  }
  return paths;
}

async function verifyFilesMatchRoot(
  checkout: StagedCheckout,
  patchPath: string,
  expectedDir: string,
  errorMessage: (relative: string) => string,
): Promise<void> {
  const liveRoot = await realpath(checkout.source);
  const expectedRoot = await realpath(expectedDir);
  await verifyHeadUnchanged(checkout, liveRoot);
  for (const relative of await touchedPatchPaths(checkout, patchPath)) {
    const expectedHash = await fileSha256(path.join(expectedRoot, ...relative.split('/')));
    const liveHash = await fileSha256(path.join(liveRoot, ...relative.split('/')));
    if (expectedHash !== liveHash) {
      throw new Error(errorMessage(relative));
    }
  }
}

export async function verifyBaseUnchanged(checkout: StagedCheckout, patchPath: string): Promise<void> {
  await verifyFilesMatchRoot(
    checkout,
    patchPath,
    checkout.baseline,
    (relative) => `Local file "${relative}" changed since the OpenCode snapshot was taken. Review aborted to protect local edits.`,
  );
}

export async function verifyPostApply(checkout: StagedCheckout, patchPath: string): Promise<void> {
  await verifyFilesMatchRoot(
    checkout,
    patchPath,
    checkout.workspace,
    (relative) => `Local file "${relative}" changed concurrently during patch apply. Please inspect your working tree.`,
  );
}

export async function reviewAndApply(checkout: StagedCheckout, dataDir: string, timeoutSec: number): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Review and apply requires a local terminal.');
  const patch = await checkoutPatch(checkout);
  if (!patch) {
    console.log('No staged changes to apply.');
    return false;
  }
  if (redactOpenCode(patch) !== patch) throw new Error('The staged diff contains secret-like values. Review is blocked.');
  const directory = await mkdtemp(path.join(path.dirname(checkout.workspace), '.review-'));
  try {
    const filename = path.join(directory, 'review.patch');
    await writeFile(filename, patch, { flag: 'wx', mode: 0o600 });
    await verifyBaseUnchanged(checkout, filename);
    const args = ['--whitespace=nowarn', '-p2', '--', filename];
    await git(checkout.source, ['apply', '--check', ...args]);
    console.log(patch);
    const id = randomUUID();
    const timer = setTimeout(() => promptQueue.cancel(id), Math.min(timeoutSec * 1000, 86_400_000));
    const reply = await promptQueue.askChoice(`Apply this patch to ${checkout.source}? [Y]es / [N]o (default: N): `, ['Y', 'N'], 'N', id)
      .catch((error: Error) => {
        if (error.message === 'REQUEST_CANCELLED') return 'N';
        throw error;
      }).finally(() => clearTimeout(timer));
    if (reply !== 'Y') return false;
    const locks = path.join(dataDir, 'review-locks');
    await mkdir(locks, { recursive: true, mode: 0o700 });
    const lockPath = path.join(locks, createHash('sha256').update(checkout.source).digest('hex'));
    const lock = await open(lockPath, 'wx', 0o600);
    try {
      await verifyBaseUnchanged(checkout, filename);
      await git(checkout.source, ['apply', ...args]);
      await verifyPostApply(checkout, filename);
    } finally {
      await lock.close();
      await unlink(lockPath);
    }
    return true;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareCheckout } from '../agent/dist/opencode/checkout.js';
import { checkoutPatch, checkpointCheckout, verifyBaseUnchanged, verifyPostApply } from '../agent/dist/opencode/review.js';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lwa-checkout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  await mkdir(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  return { root, repo, git };
}

test('a staged checkout uses committed content and excludes credentials and project configuration', async (t) => {
  const { root, repo, git } = await fixture(t);
  await writeFile(path.join(repo, 'main.txt'), 'committed\n');
  await writeFile(path.join(repo, '.env'), 'FIXTURE_SECRET=synthetic');
  await writeFile(path.join(repo, '.env.example'), 'EXAMPLE=\n');
  await writeFile(path.join(repo, 'opencode.json'), '{}');
  await mkdir(path.join(repo, '.opencode', 'plugins'), { recursive: true });
  await writeFile(path.join(repo, '.opencode', 'plugins', 'fixture.js'), '// synthetic');
  git('add', '-f', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'initial');
  await writeFile(path.join(repo, 'main.txt'), 'uncommitted\n');
  await writeFile(path.join(repo, 'untracked'), 'untracked\n');

  const stage = await prepareCheckout(repo, path.join(root, 'staged'));
  assert.deepEqual((await readdir(stage.workspace)).sort(), ['.env.example', 'main.txt']);
  assert.equal(await readFile(path.join(stage.workspace, 'main.txt'), 'utf8'), 'committed\n');
  await writeFile(path.join(stage.workspace, 'main.txt'), 'worker change\n');
  assert.equal(await readFile(path.join(repo, 'main.txt'), 'utf8'), 'uncommitted\n');
  assert.deepEqual(await prepareCheckout(repo, path.join(root, 'staged')), stage);
  assert.equal(await readFile(path.join(stage.workspace, 'main.txt'), 'utf8'), 'worker change\n');
  const patch = await checkoutPatch(stage);
  assert.match(patch, /-committed\n\+worker change/);
  const patchFile = path.join(root, 'fixture.patch');
  await writeFile(patchFile, patch);
  assert.throws(() => git('apply', '--check', '-p2', patchFile));
  assert.equal(await readFile(path.join(repo, 'main.txt'), 'utf8'), 'uncommitted\n');
  await writeFile(path.join(repo, 'main.txt'), 'committed\n');
  git('apply', '--check', '-p2', patchFile);
  const checkpoint = await checkpointCheckout(stage);
  try {
    await writeFile(path.join(stage.workspace, 'new.txt'), 'added\n');
    await rm(path.join(stage.workspace, 'main.txt'));
    const changes = await checkpoint.finish();
    assert.deepEqual(changes.files, [
      { path: 'main.txt', change: 'deleted', additions: 0, deletions: 1 },
      { path: 'new.txt', change: 'added', additions: 1, deletions: 0 },
    ]);
  } finally {
    await checkpoint.dispose();
  }
});

test('a committed symlink is excluded even when the host cannot create links', async (t) => {
  const { root, repo, git } = await fixture(t);
  // Git stores the target as a mode 120000 blob, independent of host link privileges.
  const target = path.join(root, 'target');
  await writeFile(target, path.join(root, 'outside'));
  const blob = git('hash-object', '-w', target).toString().trim();
  git('update-index', '--add', '--cacheinfo', '120000', blob, 'linked');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'link');
  const stage = await prepareCheckout(repo, path.join(root, 'staged'));
  assert.deepEqual(await readdir(stage.workspace), []);
  assert.deepEqual(await readdir(stage.baseline), []);
});

for (const kind of ['file', 'directory']) {
  test(`a staged ${kind} link cannot enter the diff`, async (t) => {
    const { root, repo, git } = await fixture(t);
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'empty');
    const stage = await prepareCheckout(repo, path.join(root, 'staged'));
    const outside = path.join(root, 'outside');
    if (kind === 'file') await writeFile(outside, 'private');
    else await mkdir(outside);
    try {
      await symlink(outside, path.join(stage.workspace, 'new-link'), kind === 'file' ? 'file' : 'junction');
    } catch (error) {
      if (process.platform !== 'win32' || kind !== 'file' || !['EPERM', 'EACCES'].includes(error.code)) throw error;
      return t.skip('Windows account cannot create file symlinks');
    }
    await assert.rejects(checkoutPatch(stage), /link or special file/);
  });
}

test('verifyBaseUnchanged and verifyPostApply catch drift and handle non-canonical source paths', async (t) => {
  const { root, repo, git } = await fixture(t);
  await writeFile(path.join(repo, 'app.txt'), 'v1\n');
  git('add', 'app.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'init');

  const stage = await prepareCheckout(repo, path.join(root, 'staged'));
  await writeFile(path.join(stage.workspace, 'app.txt'), 'v2\n');
  const patch = await checkoutPatch(stage);
  const patchFile = path.join(root, 'review.patch');
  await writeFile(patchFile, patch);

  const uncanonical = { ...stage, source: path.join(repo, '.', '..', path.basename(repo)) };
  await verifyBaseUnchanged(uncanonical, patchFile);

  await writeFile(path.join(repo, 'app.txt'), 'local-edit\n');
  await assert.rejects(verifyBaseUnchanged(uncanonical, patchFile), /changed since the OpenCode snapshot/);

  await writeFile(path.join(repo, 'app.txt'), 'raced-after-apply\n');
  await assert.rejects(verifyPostApply(uncanonical, patchFile), /changed concurrently during patch apply/);

  await writeFile(path.join(repo, 'app.txt'), 'v2\n');
  await verifyPostApply(uncanonical, patchFile);

  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'second');
  await assert.rejects(verifyBaseUnchanged(uncanonical, patchFile), /Repository HEAD changed/);
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareCheckout } from '../agent/dist/opencode/checkout.js';
import { checkoutPatch, checkpointCheckout } from '../agent/dist/opencode/review.js';

test('a staged checkout uses committed content and excludes credential files, links, and project configuration', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lwa-checkout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  await mkdir(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  git('init', '-q');
  await writeFile(path.join(repo, 'main.txt'), 'committed\n');
  await writeFile(path.join(repo, '.env'), 'FIXTURE_SECRET=synthetic');
  await writeFile(path.join(repo, '.env.example'), 'EXAMPLE=\n');
  await writeFile(path.join(repo, 'opencode.json'), '{}');
  await mkdir(path.join(repo, '.opencode', 'plugins'), { recursive: true });
  await writeFile(path.join(repo, '.opencode', 'plugins', 'fixture.js'), '// synthetic');
  await symlink('/nonexistent-outside-stage', path.join(repo, 'linked'));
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
  await symlink('/nonexistent-outside-stage', path.join(stage.workspace, 'new-link'));
  await assert.rejects(checkoutPatch(stage), /link or special file/);
});

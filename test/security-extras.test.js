import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SandboxManager } from '../agent/dist/security/sandbox.js';
import { PermissionEngine } from '../agent/dist/security/permissions.js';
import { promptQueue } from '../agent/dist/prompt/interactive.js';
import { undoManager } from '../agent/dist/security/undo.js';

test('UndoManager: undo and redo create, update, and delete operations', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lwa-undo-'));
  const filePath = path.join(tmpDir, 'sample.txt');

  try {
    // 1. Create new file
    const beforeCreate = undoManager.captureBefore(filePath);
    assert.equal(beforeCreate, null);
    fs.writeFileSync(filePath, 'v1', 'utf8');
    undoManager.record(filePath, beforeCreate);

    // 2. Update existing file
    const beforeUpdate = undoManager.captureBefore(filePath);
    assert.ok(beforeUpdate);
    fs.writeFileSync(filePath, 'v2', 'utf8');
    undoManager.record(filePath, beforeUpdate);

    // 3. Delete file
    const beforeDelete = undoManager.captureBefore(filePath);
    assert.ok(beforeDelete);
    fs.unlinkSync(filePath);
    undoManager.record(filePath, beforeDelete);

    // Undo delete -> restores v2
    const u1 = undoManager.undo();
    assert.equal(u1.ok, true);
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'v2');

    // Undo update -> restores v1
    const u2 = undoManager.undo();
    assert.equal(u2.ok, true);
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'v1');

    // Undo create -> removes file
    const u3 = undoManager.undo();
    assert.equal(u3.ok, true);
    assert.equal(fs.existsSync(filePath), false);

    // Redo create -> restores v1
    const r1 = undoManager.redo();
    assert.equal(r1.ok, true);
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'v1');

    // Redo update -> restores v2
    const r2 = undoManager.redo();
    assert.equal(r2.ok, true);
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'v2');

    // Redo delete -> removes file again
    const r3 = undoManager.redo();
    assert.equal(r3.ok, true);
    assert.equal(fs.existsSync(filePath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('UndoManager: evicts oldest entries when exceeding maxEntries', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lwa-undo-max-'));
  const filePath = path.join(tmpDir, 'item.txt');
  const prevMax = undoManager.getMaxEntries();

  try {
    undoManager.setMaxEntries(2);
    fs.writeFileSync(filePath, 'v1', 'utf8');
    undoManager.record(filePath, null);
    const b2 = undoManager.captureBefore(filePath);
    fs.writeFileSync(filePath, 'v2', 'utf8');
    undoManager.record(filePath, b2);
    const b3 = undoManager.captureBefore(filePath);
    fs.writeFileSync(filePath, 'v3', 'utf8');
    undoManager.record(filePath, b3);

    assert.equal(undoManager.counts().undo, 2);
    assert.equal(undoManager.undo().ok, true);
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'v2');
    assert.equal(undoManager.undo().ok, true);
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'v1');
    assert.equal(undoManager.undo().ok, false);
  } finally {
    undoManager.setMaxEntries(prevMax);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('UndoManager: maxEntries=0 disables recording and clears stacks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lwa-undo-zero-'));
  const filePath = path.join(tmpDir, 'item.txt');
  const prevMax = undoManager.getMaxEntries();

  try {
    fs.writeFileSync(filePath, 'v1', 'utf8');
    undoManager.setMaxEntries(0);
    assert.equal(undoManager.captureBefore(filePath), null);
    undoManager.record(filePath, Buffer.from('v0'));
    assert.deepEqual(undoManager.counts(), { undo: 0, redo: 0 });
    assert.equal(undoManager.undo().ok, false);
  } finally {
    undoManager.setMaxEntries(prevMax);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PermissionEngine --tracked-only: allows Git-tracked files and blocks untracked files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lwa-tracked-'));
  const trackedFile = path.join(tmpDir, 'tracked.txt');
  const untrackedFile = path.join(tmpDir, 'untracked.txt');

  try {
    fs.writeFileSync(trackedFile, 'hello', 'utf8');
    fs.writeFileSync(untrackedFile, 'secret', 'utf8');
    execFileSync('git', ['init'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['add', 'tracked.txt'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpDir, stdio: 'ignore' });

    const sandbox = new SandboxManager(tmpDir);
    const permissions = new PermissionEngine(sandbox, true, true);

    const trackedRead = await permissions.checkReadPermission(trackedFile);
    assert.equal(trackedRead.allowed, true);

    const untrackedRead = await permissions.checkReadPermission(untrackedFile);
    assert.equal(untrackedRead.allowed, false);
    assert.match(untrackedRead.reason || '', /tracked-only/i);

    const untrackedWrite = await permissions.checkWritePermission(untrackedFile, 'write', () => {});
    assert.equal(untrackedWrite.allowed, false);
    assert.match(untrackedWrite.reason || '', /tracked-only/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PermissionEngine Hardlink Guard: blocks auto-approve on hardlinked files (nlink > 1)', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lwa-hardlink-'));
  const originalFile = path.join(tmpDir, 'secret.txt');
  const hardlinkFile = path.join(tmpDir, 'notes.txt');

  try {
    fs.writeFileSync(originalFile, 'TOP_SECRET=123', 'utf8');
    try {
      fs.linkSync(originalFile, hardlinkFile);
    } catch {
      t.skip('Filesystem does not support hardlinks');
      return;
    }

    const sandbox = new SandboxManager(tmpDir);
    const permissions = new PermissionEngine(sandbox, true, false);

    let prompted = false;
    const origAskChoice = promptQueue.askChoice.bind(promptQueue);
    promptQueue.askChoice = async () => {
      prompted = true;
      return 'N';
    };

    try {
      const readRes = await permissions.checkReadPermission(hardlinkFile);
      assert.equal(prompted, true);
      assert.equal(readRes.allowed, false);
      assert.match(readRes.reason || '', /hardlinked path \(nlink=2\)/i);
    } finally {
      promptQueue.askChoice = origAskChoice;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

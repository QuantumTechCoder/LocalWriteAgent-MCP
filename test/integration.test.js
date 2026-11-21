import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSessionKey, isValidSessionKey } from '../agent/dist/keygen.js';
import { isSensitivePath } from '../agent/dist/security/sensitive.js';
import { SandboxManager } from '../agent/dist/security/sandbox.js';
import { WebSocket } from 'ws';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { RpcHandler } from '../agent/dist/rpcHandler.js';
import { PermissionEngine } from '../agent/dist/security/permissions.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

test('Key Generator: produces 10-character uppercase alphanumeric keys', () => {
  for (let i = 0; i < 50; i++) {
    const key = generateSessionKey();
    assert.equal(key.length, 10);
    assert.equal(isValidSessionKey(key), true);
    assert.match(key, /^[A-Z0-9]{10}$/);
  }

  // Check invalid formats
  assert.equal(isValidSessionKey(''), false);
  assert.equal(isValidSessionKey('short'), false);
  assert.equal(isValidSessionKey('TOOLONGA1B2C'), false);
  assert.equal(isValidSessionKey('lower12345'), false);
  assert.equal(isValidSessionKey('SPECIAL!12'), false);
});

test('Sensitive Files: correctly identifies sensitive files', () => {
  assert.equal(isSensitivePath('.env').isSensitive, true);
  assert.equal(isSensitivePath('.env.production').isSensitive, true);
  assert.equal(isSensitivePath('.env.local').isSensitive, true);
  assert.equal(isSensitivePath('id_rsa').isSensitive, true);
  assert.equal(isSensitivePath('id_ed25519').isSensitive, true);
  assert.equal(isSensitivePath('cert.pem').isSensitive, true);
  assert.equal(isSensitivePath('private.key').isSensitive, true);
  assert.equal(isSensitivePath('/project/.git/config').isSensitive, true);
  assert.equal(isSensitivePath('credentials.json').isSensitive, true);

  // Normal files
  assert.equal(isSensitivePath('index.ts').isSensitive, false);
  assert.equal(isSensitivePath('package.json').isSensitive, false);
  assert.equal(isSensitivePath('README.md').isSensitive, false);
});

test('Sandbox: enforces canonical path resolution and boundary checks', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-sandbox-test-'));
  try {
    const sandbox = new SandboxManager(tempDir);

    assert.equal(sandbox.isInsideCwd('file.txt'), true);
    assert.equal(sandbox.isInsideCwd('./sub/folder/file.ts'), true);

    // Traversal check
    const outsideTarget = path.join(tempDir, '..', 'should-be-outside.txt');
    assert.equal(sandbox.isInsideCwd(outsideTarget), false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('End-to-End WebSocket Relay and Tool Execution Loopback', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-e2e-test-'));
  const testPort = 3999;
  const sessionKey = 'TESTKEY123';

  // 1. Mock Relay WebSocket Server
  const httpServer = createServer();
  const wss = new WebSocketServer({ noServer: true });
  let activeSocket = null;
  const pendingRequests = new Map();

  httpServer.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      activeSocket = ws;
      ws.on('message', (data) => {
        const payload = JSON.parse(data.toString());
        if (payload.id && pendingRequests.has(payload.id)) {
          const resolver = pendingRequests.get(payload.id);
          pendingRequests.delete(payload.id);
          resolver(payload.result);
        }
      });
    });
  });

  await new Promise((resolve) => httpServer.listen(testPort, resolve));

  const dispatchTool = (toolName, args) => {
    const id = 'req-' + Math.random().toString(36).substring(2);
    return new Promise((resolve) => {
      pendingRequests.set(id, resolve);
      activeSocket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name: toolName, arguments: args },
        })
      );
    });
  };

  // 2. Setup Agent & WebSocket Client
  const sandbox = new SandboxManager(tempDir);
  const permissions = new PermissionEngine(sandbox, false); // Default mode (auto-approve inside CWD)
  const rpcHandler = new RpcHandler(sandbox, permissions);

  const clientWs = new WebSocket(`ws://localhost:${testPort}/connect?key=${sessionKey}`);

  clientWs.on('message', async (data) => {
    const req = JSON.parse(data.toString());
    if (req.method === 'tools/call') {
      const result = await rpcHandler.handleRequest(req);
      clientWs.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }));
    }
  });

  await new Promise((resolve) => clientWs.on('open', resolve));

  try {
    // 3. Test write_file tool over the tunnel
    const writeResult = await dispatchTool('write_file', {
      session_key: sessionKey,
      file_path: 'hello.txt',
      content: 'Hello MCP World!\nLine 2',
    });

    assert.equal(writeResult.isError, false);
    assert.match(writeResult.content[0].text, /Successfully created file/);

    // Verify file actually created on disk
    const onDiskContent = fs.readFileSync(path.join(tempDir, 'hello.txt'), 'utf8');
    assert.equal(onDiskContent, 'Hello MCP World!\nLine 2');

    // 4. Test read_file tool with line range
    const readResult = await dispatchTool('read_file', {
      session_key: sessionKey,
      file_path: 'hello.txt',
      start_line: 1,
      end_line: 1,
    });

    assert.equal(readResult.isError, false);
    assert.match(readResult.content[0].text, /Hello MCP World!/);

    // 5. Test patch_file tool
    const patchResult = await dispatchTool('patch_file', {
      session_key: sessionKey,
      file_path: 'hello.txt',
      target_text: 'Hello MCP World!',
      replacement_text: 'Patched Content Here!',
    });

    assert.equal(patchResult.isError, false);
    assert.match(patchResult.content[0].text, /Successfully patched/);

    const patchedDiskContent = fs.readFileSync(path.join(tempDir, 'hello.txt'), 'utf8');
    assert.equal(patchedDiskContent, 'Patched Content Here!\nLine 2');

    // 6. Test list_tree tool
    const listResult = await dispatchTool('list_tree', {
      session_key: sessionKey,
      dir_path: '.',
    });

    assert.equal(listResult.isError, false);
    assert.match(listResult.content[0].text, /hello\.txt/);

    // 7. Test delete_file tool
    const deleteResult = await dispatchTool('delete_file', {
      session_key: sessionKey,
      file_path: 'hello.txt',
    });

    assert.equal(deleteResult.isError, false);
    assert.match(deleteResult.content[0].text, /Successfully deleted/);
    assert.equal(fs.existsSync(path.join(tempDir, 'hello.txt')), false);
  } finally {
    clientWs.close();
    await new Promise((resolve) => httpServer.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

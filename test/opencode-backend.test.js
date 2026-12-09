import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { OpenCodeV2Backend } from '../agent/dist/opencode/backend/v2.js';

test('OpenCode V2 discovery maps actual HTTP response fields and ignores private fields', async (t) => {
  const model = { providerID: 'example', id: 'catalog-id', modelID: 'upstream-id', enabled: true };
  let agentRequests = 0;
  const server = createServer((request, response) => {
    assert.equal(request.headers.authorization, 'Basic ' + Buffer.from('opencode:fixture').toString('base64'));
    response.setHeader('Content-Type', 'application/json');
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/api/agent') {
      if (++agentRequests === 1) {
        response.end(JSON.stringify({ data: [] }));
        return;
      }
      response.end(JSON.stringify({ data: [
        { id: 'build', mode: 'primary', description: 'Build', system: 'private instructions' },
        { id: 'title', mode: 'primary', hidden: true },
      ] }));
    } else if (url.pathname === '/api/model') {
      assert.equal(url.searchParams.get('types'), 'chat');
      response.end(JSON.stringify({ data: [model, { ...model, id: 'disabled', enabled: false }] }));
    } else if (url.pathname === '/api/model/default') {
      response.end(JSON.stringify({ data: model }));
    } else {
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const backend = new OpenCodeV2Backend(`http://127.0.0.1:${server.address().port}`, 'fixture');
  assert.deepEqual(await backend.listAgents(), [{ id: 'build', mode: 'primary', description: 'Build' }]);
  assert.equal(agentRequests, 2);
  assert.deepEqual(await backend.listModels(), {
    default: { provider: 'example', model: 'catalog-id' },
    models: [{ provider: 'example', model: 'catalog-id' }],
  });
});

test('SDK discovery maps backend failures without forwarding server response text', async (t) => {
  const server = createServer((_, response) => {
    response.writeHead(503, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: 'sensitive server detail' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const backend = new OpenCodeV2Backend(`http://127.0.0.1:${server.address().port}`);
  await assert.rejects(backend.listAgents(), {
    code: 'OPENCODE_UNAVAILABLE',
    message: 'OpenCode discovery was unavailable.',
  });
});

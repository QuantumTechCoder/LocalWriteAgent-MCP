import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';

test('cancelling queued and active prompts leaves the next terminal question usable', { timeout: 5000 }, async (t) => {
  const module = new URL('../agent/dist/prompt/interactive.js', import.meta.url);
  const code = `
    import { promptQueue } from ${JSON.stringify(module.href)};
    const first = promptQueue.ask('First question: ', 'first');
    const second = promptQueue.ask('Cancelled queued question: ', 'second');
    const third = promptQueue.ask('Third question: ', 'third');
    const answered = Promise.allSettled([first, second, third]);
    promptQueue.cancel('second');
    setImmediate(() => promptQueue.cancel('first'));
    const result = await answered;
    console.log(JSON.stringify(result.map((entry) => entry.status === 'fulfilled' ? entry.value : entry.reason.message)));
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  let output = '';
  let answered = false;
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
    if (!answered && output.includes('Third question:')) {
      answered = true;
      child.stdin.end('YES\n');
    }
  });
  const [status] = await once(child, 'close');
  assert.equal(status, 0);
  assert.match(output, /First question:/);
  assert.doesNotMatch(output, /Cancelled queued question:/);
  assert.match(output, /\["REQUEST_CANCELLED","REQUEST_CANCELLED","YES"\]/);
});

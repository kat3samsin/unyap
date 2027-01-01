import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../caption-source.js', import.meta.url), 'utf8');
function reader(fetch, storage = new Map()) {
  const tab = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  return vm.runInNewContext(source + '\ncreateCaptionSource(tab)', {
    tab, fetch, AbortSignal, setTimeout: callback => callback(),
  });
}

test('retries a temporary failure once and stops if the selection changes', async () => {
  let requests = 0;
  const captions = reader(async () => {
    requests++;
    return new Response('', { status: 503 });
  });
  let retries = 0;
  const result = await captions.load('first', null, () => retries++);
  assert.match(result.error, /Try again later/);
  assert.equal(requests, 2);
  assert.equal(retries, 1);
  const controller = new AbortController();
  await assert.rejects(captions.load('second', controller.signal, () => controller.abort()), { name: 'AbortError' });
  assert.equal(requests, 3);
});

test('rate limits survive reloads and leave earlier captions and pasted text readable', async () => {
  const storage = new Map();
  let requests = 0;
  const fetch = async () => ++requests === 1
    ? Response.json({ lines: [{ content: 'First.' }] })
    : new Response('', { status: 429, headers: { 'retry-after': '90' } });
  const captions = reader(fetch, storage);
  await captions.load('first');
  const start = Date.now();
  const limited = await captions.load('second');
  assert.ok(limited.retryAt >= start + 90000);
  const pasted = captions.paste('second', '0:03\nSecond.\n[1:20] More.\nPlain text.');
  assert.deepEqual(Array.from(pasted.lines, line => line.time), ['0:03', '1:20', '']);
  assert.equal(captions.paste('second', ' \n0:03'), null);
  const restored = reader(fetch, storage);
  assert.equal((await restored.load('third')).retryAt, limited.retryAt);
  assert.equal((await restored.load('first')).lines[0].content, 'First.');
  assert.equal((await restored.load('second')).pasted, true);
  assert.equal(requests, 2);
  restored.clear();
  assert.equal(storage.size, 0);
});

test('missing captions, access checks and browser connection errors wait for the reader', async () => {
  for (const [status, reason, message] of [[404, '', /No English/], [403, 'restricted', /YouTube restricted/], [403, '', /Reload/], [0, '', /connection/]]) {
    const captions = reader(async () => {
      if (!status) throw new TypeError('fetch failed');
      return Response.json({ reason }, { status });
    });
    const result = await captions.load('video', null, () => assert.fail('Unexpected automatic retry'));
    assert.match(result.error, message);
  }
});

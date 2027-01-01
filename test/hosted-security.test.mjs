import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { cleanTranscript } from '../reader-ai.mjs';
import { Player } from '../hosted/player.js';

execFileSync(process.execPath, ['hosted/build.mjs'], { cwd: new URL('../', import.meta.url) });
const built = name => readFile(new URL('../dist/hosted/' + name, import.meta.url), 'utf8');
const bootstrap = (await built('bootstrap.js'))
  .replace("await import('/__spacefast/client.js')", 'sdk')
  .replace("await import('/reader-ai.js')", 'ai')
  .replace("await import('/app.js?v=caption-recovery')", 'app');
const owner = { state: 'authenticated', principal: 'account:one' };
const guest = { state: 'anonymous' };
const key = 'watchpaper-summary-key-openai';
const request = { provider: 'openai', apiKey: 'synthetic', signal: AbortSignal.timeout(5000) };

async function reader(initial = owner) {
  const listeners = {};
  const addEventListener = (name, callback) => { listeners[name] = callback; };
  const storage = () => ({
    getItem(name) { return this[name] ?? null; },
    setItem(name, value) { this[name] = value; },
    removeItem(name) { delete this[name]; },
  });
  const window = { addEventListener, localStorage: storage(), sessionStorage: storage() };
  window.localStorage['vidreader-logout'] = 'old-account/1';
  const input = { value: '' };
  const document = {
    addEventListener, body: {}, documentElement: { dataset: {}, style: { setProperty() {} } },
    querySelector: id => id === '#summary-key' ? input : { addEventListener, close() {} },
  };
  const tab = { window, document, listeners, input, session: initial, calls: [], reloads: 0 };
  await vm.runInNewContext(bootstrap, {
    window, document, AbortController, AbortSignal, matchMedia: () => ({ matches: false }),
    BroadcastChannel: class {
      constructor(name) { this.name = name; tab.channel = this; }
      postMessage(data) { this.data = data; }
    },
    fetch: () => Response.json({ lines: [{ content: 'sample' }] }),
    location: { reload() { tab.reloads++; }, replace(url) { tab.destination = url; } },
    sdk: { space: { access: { getSession: () => tab.session } } },
    ai: { generateWithKey(args) { tab.calls.push(args); tab.session = guest; return 'malformed response'; } },
    app: { start(queue, keys, transcript, check, generate) { Object.assign(tab, { queue, keys, transcript, check, generate }); } },
  });
  tab.keys.setItem(key, request.apiKey);
  return tab;
}

test('focus and visibility detect account changes in either direction and preserve the queue', async () => {
  for (const [from, to, event] of [[owner, guest, 'focus'], [guest, owner, 'visibilitychange'], [owner, { ...owner, principal: 'account:two' }, 'focus']]) {
    const tab = await reader(from);
    tab.input.value = request.apiKey;
    tab.queue.setItem('queue', 'saved');
    tab.session = to;
    tab.listeners[event]();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tab.reloads, 1);
    assert.equal(tab.input.value, '');
    assert.equal(tab.keys.getItem(key), null);
    tab.queue.setItem('queue', 'late write');
    assert.equal(tab.queue.getItem('queue'), 'saved');
  }
});

test('cleanup rechecks the owner before retrying and blocks failed session checks', async () => {
  const tab = await reader();
  const lines = [{ id: 0, content: 'Sample transcript.' }];
  await assert.rejects(cleanTranscript({ ...request, lines }, request.signal, tab.generate), /session or API key changed/);
  assert.equal(tab.calls.length, 1);
  assert.equal(tab.calls[0].signal.aborted, true);
  const unavailable = await reader();
  unavailable.session = Promise.reject(new Error('offline'));
  await assert.rejects(unavailable.generate(request), /session or API key changed/);
  assert.equal(unavailable.calls.length, 0);
});

test('opening sign-in in another tab clears guest data and leaves the reader usable', async () => {
  const tab = await reader(guest);
  tab.input.value = request.apiKey;
  await tab.transcript.load('cached');
  await tab.generate(request);
  const pending = tab.generate(request);
  const captions = tab.transcript.load('pending');
  tab.listeners.click({ metaKey: true });
  assert.ok(!tab.document.body.hidden);
  assert.equal(tab.keys.getItem(key), null);
  assert.equal(tab.input.value, '');
  assert.equal(tab.calls[0].signal.aborted, true);
  tab.keys.setItem(key, request.apiKey);
  await assert.rejects(pending, /session or API key changed/);
  await assert.rejects(captions, { name: 'AbortError' });
  assert.equal(tab.queue.getItem('vidreader-last-transcript'), null);
  await tab.generate(request);
  assert.equal(tab.calls[1].signal.aborted, false);
  await tab.transcript.load('new');
  assert.equal(JSON.parse(tab.queue.getItem('vidreader-last-transcript')).videoId, 'new');
});

test('middle-clicking sign-in clears guest keys and invalidates pending settings checks', async () => {
  const tab = await reader(guest);
  const pending = Promise.withResolvers();
  tab.session = pending.promise;
  const check = tab.check();
  tab.listeners.auxclick({ type: 'auxclick', button: 1 });
  assert.equal(tab.keys.getItem(key), null);
  pending.resolve(guest);
  assert.equal(await check, false);
  tab.session = guest;
  assert.equal(await tab.check(), true);
});

test('logout blocks pending requests, removes the marker and signs out only matching tabs', async () => {
  const tab = await reader();
  assert.equal(tab.window.localStorage.getItem('vidreader-logout'), null);
  const pending = Promise.withResolvers();
  tab.session = pending.promise;
  const action = tab.generate(request);
  const click = Object.assign(new Event('click', { cancelable: true }), { metaKey: true });
  tab.listeners.click(click);
  assert.equal(click.defaultPrevented, true);
  assert.equal(tab.destination, '/__spacefast/access/logout?return=/');
  pending.resolve(owner);
  await assert.rejects(action, /session or API key changed/);
  assert.equal(tab.calls.length, 0);
  assert.equal(tab.window.localStorage.getItem('vidreader-logout'), null);
  const other = await reader();
  other.listeners.storage({ key: 'vidreader-logout', newValue: 'account%3Atwo/1' });
  assert.equal(other.keys.getItem(key), request.apiKey);
  other.listeners.storage({ key: 'vidreader-logout', newValue: 'account%3Aone/1' });
  assert.equal(other.keys.getItem(key), null);
  assert.equal(other.destination, '/');
});

test('middle-clicking sign-out still notifies other tabs when storage is full', async () => {
  const tab = await reader();
  const other = await reader();
  tab.window.localStorage.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  const click = Object.assign(new Event('auxclick', { cancelable: true }), { button: 1 });
  tab.listeners.auxclick(click);
  assert.equal(click.defaultPrevented, true);
  assert.equal(tab.destination, '/__spacefast/access/logout?return=/');
  assert.equal(tab.keys.getItem(key), null);
  assert.equal(tab.window.localStorage.getItem('vidreader-logout'), null);
  assert.equal(other.channel.name, tab.channel.name);
  other.channel.onmessage({ data: 'account%3Atwo' });
  assert.equal(other.keys.getItem(key), request.apiKey);
  other.channel.onmessage({ data: tab.channel.data });
  assert.equal(other.keys.getItem(key), null);
  assert.equal(other.destination, '/');
});

test('hosted pages allow only same-origin scripts and both AI actions use the session guard', async () => {
  const { default: handler } = await import('../dist/hosted/handler.mjs');
  const response = await handler.fetch(new Request('https://example.org/reader/'));
  assert.match(response.headers.get('content-security-policy'), /script-src 'self';/);
  const landing = await built('index.html');
  assert.match(landing.slice(0, landing.indexOf('<link')), /Content-Security-Policy.*script-src 'self';/);
  const { headers } = JSON.parse(await built('sf.jsonc'));
  for (const path of ['/', '/index.html']) {
    const rule = headers.find(rule => rule.source === path);
    assert.equal(rule.headers.find(header => header.key === 'Content-Security-Policy').value, "frame-ancestors 'none'");
  }
  const app = await built('app.js');
  assert.doesNotMatch(app, /iframe_api/);
  assert.match(app, /await summarize\([^;]*, generate\)/);
  assert.match(app, /await cleanTranscript\([^;]*, generate\)/);
});

test('only the active YouTube frame can report a valid playback position', t => {
  const origin = 'https://www.youtube-nocookie.com';
  const source = { postMessage(data, target) { assert.equal(target, origin); } };
  const window = new EventTarget();
  globalThis.window = window;
  const player = new Player({ contentWindow: source }, { events: {} });
  t.after(() => { player.destroy(); delete globalThis.window; });
  function position(currentTime, overrides) {
    const data = JSON.stringify({ channel: 'widget', id: 1, event: 'infoDelivery', info: { currentTime } });
    window.dispatchEvent(Object.assign(new Event('message'), { origin, source, data, ...overrides }));
  }
  position(12.5);
  position(30, { source: {} });
  position(40, { origin: 'https://example.org' });
  position(-1);
  position('50');
  assert.equal(player.getCurrentTime(), 12.5);
});

test('classifies failures from both YouTube requests before reporting missing captions', async t => {
  const { default: handler } = await import('../dist/hosted/handler.mjs');
  const track = { languageCode: 'en', baseUrl: 'https://www.youtube.com/api/timedtext' };
  const player = tracks => Response.json({
    playabilityStatus: { status: 'OK' },
    captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } },
  });
  const limited = () => new Response('', { status: 429, headers: { 'retry-after': '90' } });
  const responses = [
    limited(), player([track]), limited(), player([]),
    Response.json({ playabilityStatus: { status: 'LOGIN_REQUIRED' } }),
    player([track]), new Response(''), new Response('', { status: 500 }),
  ];
  t.mock.method(globalThis, 'fetch', async () => {
    if (!responses.length) throw new TypeError('private network diagnostics');
    return responses.shift();
  });
  for (const status of [429, 429, 404, 403, 503, 503, 502]) {
    const response = await handler.fetch(new Request('https://example.org/api/transcript?videoId=abcdefghijk'));
    assert.equal(response.status, status);
    if (status === 429) assert.equal(response.headers.get('retry-after'), '90');
    const body = await response.json();
    if (status === 403) assert.equal(body.reason, 'restricted');
    assert.doesNotMatch(body.error, /private network diagnostics/);
  }
});

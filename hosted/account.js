// Remove keys saved by earlier versions, including keys for other accounts in this tab.
for (const key of Object.keys(window.sessionStorage)) {
  if (/^(?:[^:]+:)?watchpaper-summary-key(?:-openai|-anthropic)?$/.test(key)) window.sessionStorage.removeItem(key);
}
const logoutKey = 'vidreader-logout';
window.localStorage.removeItem(logoutKey);

const { space } = await import('/__spacefast/client.js');
const { generateWithKey } = await import('/reader-ai.js');
function principal(session) {
  if (session.state === 'anonymous') return null;
  if (session.state === 'authenticated' && session.principal) return session.principal;
  throw new Error('Could not verify your Spacefast account.');
}
const session = await space.access.getSession();
const owner = principal(session);
const signedIn = owner !== null;
const account = signedIn ? encodeURIComponent(owner) : 'guest';
let lifetime = new AbortController();
const accountLink = document.querySelector('#account-link');
if (signedIn) {
  document.querySelector('#account-name').textContent = session.displayName || 'Spacefast';
  accountLink.href = '/__spacefast/access/logout?return=/';
  accountLink.textContent = 'Sign out';
}
const scoped = storage => ({
  getItem: key => storage.getItem(account + ':' + key),
  setItem: (key, value) => { if (!lifetime.signal.aborted) storage.setItem(account + ':' + key, value); },
  removeItem: key => { if (!lifetime.signal.aborted) storage.removeItem(account + ':' + key); },
});
const sessionStorage = scoped(window.sessionStorage);
const localStorage = signedIn ? scoped(window.localStorage) : sessionStorage;
const apiKeys = new Map();
const keyStorage = {
  getItem: key => apiKeys.get(key) ?? null,
  setItem: (key, value) => { if (!lifetime.signal.aborted) apiKeys.set(key, value); },
};
const keyInput = document.querySelector('#summary-key');
const settings = document.querySelector('#summary-dialog');
settings.addEventListener('close', () => { keyInput.value = ''; });

function clearKeys() {
  apiKeys.clear();
  keyInput.value = '';
}
window.addEventListener('pagehide', clearKeys);

function clearSession({ keepReader = false } = {}) {
  if (lifetime.signal.aborted) return;
  clearKeys();
  sessionStorage.removeItem('vidreader-last-transcript');
  lifetime.abort();
  settings.close();
  if (keepReader) lifetime = new AbortController();
  else document.body.hidden = true;
}

let focusCount = 0;
async function checkSession() {
  const { signal } = lifetime;
  if (signal.aborted) return false;
  const focus = focusCount;
  let current;
  try {
    current = principal(await space.access.getSession());
  } catch {}
  // The SDK rejects pending checks when focus starts a fresh one.
  if (focus !== focusCount || signal.aborted) return false;
  if (current === owner) return true;
  clearSession();
  location.reload();
  return false;
}
window.addEventListener('focus', () => { focusCount++; checkSession(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkSession(); });

async function generate(request) {
  const { signal } = lifetime;
  if (!await checkSession() || signal.aborted || request.apiKey !== keyStorage.getItem(`watchpaper-summary-key-${request.provider}`)) {
    throw new Error('Your session or API key changed. Try again.');
  }
  return generateWithKey({ ...request, signal: AbortSignal.any([signal, request.signal]) });
}

const logoutChannel = signedIn ? new BroadcastChannel(logoutKey) : null;
function changeAccount(event) {
  if (event.type === 'auxclick' && event.button !== 1) return;
  clearSession({ keepReader: !signedIn });
  if (!signedIn) return;
  event.preventDefault();
  try {
    // Older tabs listen only for storage events.
    window.localStorage.setItem(logoutKey, account + '/' + Date.now());
    window.localStorage.removeItem(logoutKey);
  } catch {
    logoutChannel.postMessage(account);
  }
  location.replace(accountLink.href);
}
accountLink.addEventListener('click', changeAccount);
accountLink.addEventListener('auxclick', changeAccount);
function signedOutElsewhere() {
  clearSession();
  location.replace('/');
}
if (signedIn) {
  logoutChannel.onmessage = event => { if (event.data === account) signedOutElsewhere(); };
  window.addEventListener('storage', event => {
    if (event.key === logoutKey && event.newValue?.startsWith(account + '/')) signedOutElsewhere();
  });
}
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});

// A reload can hit a temporary YouTube block after the same video just loaded.
async function hostedTranscript(videoId) {
  const key = 'vidreader-last-transcript';
  try {
    const cached = JSON.parse(sessionStorage.getItem(key));
    if (cached?.videoId === videoId) return cached.lines;
  } catch {}
  const { signal } = lifetime;
  const response = await fetch('/api/transcript?videoId=' + encodeURIComponent(videoId), { signal });
  if (response.status === 403) throw new Error('Could not access captions. Reload the reader and try again.');
  const payload = await response.json();
  signal.throwIfAborted();
  if (!response.ok) throw new Error(payload.error);
  try { sessionStorage.setItem(key, JSON.stringify({ videoId, lines: payload.lines })); } catch {}
  return payload.lines;
}

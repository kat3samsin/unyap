// Remove keys saved by earlier versions, including keys for other accounts in this tab.
for (const key of Object.keys(window.sessionStorage)) {
  if (/^(?:[^:]+:)?watchpaper-summary-key(?:-openai|-anthropic)?$/.test(key)) window.sessionStorage.removeItem(key);
}

const { space } = await import('/__spacefast/client.js');
const session = await space.access.getSession();
const signedIn = session.state === 'authenticated' && Boolean(session.principal);
const account = signedIn ? encodeURIComponent(session.principal) : 'guest';
const accountLink = document.querySelector('#account-link');
if (signedIn) {
  document.querySelector('#account-name').textContent = session.displayName || 'Spacefast';
  accountLink.href = '/__spacefast/access/logout?return=/';
  accountLink.textContent = 'Sign out';
}
const scoped = storage => ({
  getItem: key => storage.getItem(account + ':' + key),
  setItem: (key, value) => storage.setItem(account + ':' + key, value),
  removeItem: key => storage.removeItem(account + ':' + key),
});
const sessionStorage = scoped(window.sessionStorage);
const localStorage = signedIn ? scoped(window.localStorage) : sessionStorage;
const apiKeys = new Map();
const keyStorage = {
  getItem: key => apiKeys.get(key) ?? null,
  setItem: (key, value) => apiKeys.set(key, value),
};
const keyInput = document.querySelector('#summary-key');
document.querySelector('#summary-dialog').addEventListener('close', () => { keyInput.value = ''; });

function clearKeys() {
  apiKeys.clear();
  keyInput.value = '';
}
window.addEventListener('pagehide', clearKeys);

function clearSession() {
  clearKeys();
  sessionStorage.removeItem('vidreader-last-transcript');
}
accountLink.addEventListener('click', () => {
  clearSession();
  if (!signedIn) return;
  window.localStorage.setItem('vidreader-logout', account + '/' + Date.now());
  document.body.hidden = true;
});
window.addEventListener('storage', event => {
  if (event.key === 'vidreader-logout' && event.newValue?.startsWith(account + '/')) {
    clearSession();
    location.replace('/');
  }
});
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
  const response = await fetch('/api/transcript?videoId=' + encodeURIComponent(videoId));
  if (response.status === 403) throw new Error('Could not access captions. Reload the reader and try again.');
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error);
  try { sessionStorage.setItem(key, JSON.stringify({ videoId, lines: payload.lines })); } catch {}
  return payload.lines;
}

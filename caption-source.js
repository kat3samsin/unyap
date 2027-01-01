// The hosted reader supplies account-scoped tab storage and a sign-out signal.
function createCaptionSource(storage, sessionSignal = () => null) {
  const cacheKey = 'vidreader-last-transcript';
  const limitKey = 'vidreader-caption-retry-at';
  const validLines = lines => Array.isArray(lines) && lines.length > 0 && lines.every(line =>
    typeof line?.content === 'string' && line.content.trim() && (!line.time || typeof line.time === 'string')
  );
  let recent = [];
  let retryAt = 0;
  try {
    retryAt = Number(storage.getItem(limitKey)) || 0;
    const cached = JSON.parse(storage.getItem(cacheKey));
    if (cached) {
      const { previous = [], ...last } = cached;
      recent = [last, ...previous].filter(entry => validLines(entry?.lines)).slice(0, 8);
    }
  } catch {}

  function remember(videoId, lines, pasted = false) {
    const entry = { videoId, lines, pasted };
    recent = [entry, ...recent.filter(item => item.videoId !== videoId)].slice(0, 8);
    // Leave room in tab storage for the guest queue and summaries.
    let json = JSON.stringify({ ...entry, previous: recent.slice(1) });
    while (json.length > 1000000 && recent.length > 1) {
      recent.pop();
      json = JSON.stringify({ ...entry, previous: recent.slice(1) });
    }
    try {
      if (json.length <= 1000000) storage.setItem(cacheKey, json);
    } catch {}
    return entry;
  }

  function clear() {
    recent = [];
    retryAt = 0;
    storage.removeItem(cacheKey);
    storage.removeItem(limitKey);
  }

  async function load(videoId, requestSignal, onRetry) {
    const signal = AbortSignal.any([sessionSignal(), requestSignal].filter(Boolean));
    signal.throwIfAborted();
    const cached = recent.find(item => item.videoId === videoId);
    if (cached) return cached;
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      if (retryAt > Date.now()) return { retryAt, error: 'YouTube is limiting caption requests.' };
      let error;
      try {
        const response = await fetch('/api/transcript?videoId=' + encodeURIComponent(videoId), { signal });
        const payload = await response.json().catch(() => null);
        signal.throwIfAborted();
        if (response.ok && validLines(payload?.lines)) return remember(videoId, payload.lines);
        if (response.status === 429 && payload?.reason !== 'busy') {
          const delay = response.headers.get('retry-after');
          const until = /^\d+$/.test(delay) ? Date.now() + Number(delay) * 1000 : Date.parse(delay);
          retryAt = until > Date.now() ? until : Date.now() + 60000;
          try { storage.setItem(limitKey, String(retryAt)); } catch {}
          return { retryAt, error: 'YouTube is limiting caption requests.' };
        }
        if (response.status === 404) return { error: 'No English captions are available for this video.' };
        if (response.status === 401 || response.status === 403) {
          return payload?.reason === 'restricted'
            ? { error: 'YouTube restricted access to this video. Check access on YouTube.' }
            : { error: 'Could not access captions. Reload the reader and try again.' };
        }
        if (response.status === 400) return { error: 'Could not read captions for this link. Check the video on YouTube.' };
        error = payload?.reason === 'busy' ? 'The reader is busy. Try again shortly.' : 'YouTube didn’t return the captions. Try again later.';
        if (response.status === 502) error = 'Couldn’t connect to YouTube. Try again later.';
      } catch {
        signal.throwIfAborted();
        return { error: 'Couldn’t reach the reader. Check your connection and try again.' };
      }
      if (attempt) return { error };
      onRetry();
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  }

  function paste(videoId, text) {
    const lines = [];
    let time = '';
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const match = line.match(/^\[?(\d{1,3}:[0-5]\d(?::[0-5]\d)?(?:\.\d+)?)\]?(?:\s+|$)/);
      if (match) time = match[1];
      const content = line.slice(match?.[0].length || 0).trim();
      if (!content) continue;
      lines.push({ time, content });
      time = '';
    }
    return lines.length ? remember(videoId, lines, true) : null;
  }

  return { load, paste, clear };
}

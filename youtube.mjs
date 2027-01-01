const decode = value => value.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>');
const text = (xml, tag) => decode(xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1]?.replace(/<!\\[CDATA\\[|\\]\\]>/g, '').trim() || '');
export const validVideo = value => /^[\w-]{11}$/.test(value);

export class CaptionError extends Error {
  constructor(status, retryAfter = 60) {
    super({
      403: 'YouTube restricted access to this video. Open it on YouTube to check access.',
      404: 'No English captions are available for this video.',
      429: 'YouTube is temporarily limiting caption downloads. Try again later.',
      502: 'Could not connect to YouTube. Check your connection and try again.',
      503: 'Could not download captions from YouTube. Try again later.',
    }[status]);
    this.status = status;
    this.payload = { error: this.message };
    if (status === 403) this.payload.reason = 'restricted';
    this.headers = status === 429 ? { 'retry-after': String(retryAfter) } : {};
  }
}

function videoIdFromSource(source) {
  const input = source.trim();
  if (validVideo(input)) return input;
  let url;
  try {
    url = new URL(input.startsWith('http') ? input : `https://${input}`);
  } catch {
    throw new Error('Paste a valid YouTube video link.');
  }
  const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '');
  let id;
  if (host === 'youtu.be') id = url.pathname.split('/').filter(Boolean)[0];
  else if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com') {
    id = url.searchParams.get('v');
    if (!id) {
      const [kind, pathId] = url.pathname.split('/').filter(Boolean);
      if (['embed', 'live', 'shorts'].includes(kind)) id = pathId;
    }
  }
  if (!validVideo(id || '')) throw new Error('Paste a valid YouTube video link.');
  return id;
}

export async function videoFor(source) {
  const id = videoIdFromSource(source);
  const url = `https://www.youtube.com/watch?v=${id}`;
  const response = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  // Keep the reader and paste option available when YouTube withholds the title.
  if (response.status === 401 || response.status === 403) {
    return { id, title: `YouTube video · ${id}`, channel: 'YouTube', published: null, url };
  }
  if (!response.ok) throw new Error('Could not read that video. Check that it is public and try again.');
  const metadata = await response.json();
  return { id, title: metadata.title, channel: metadata.author_name, published: null, url };
}

export async function resolveChannel(source) {
  const input = source.trim();
  if (/^UC[\w-]{22}$/.test(input)) return input;
  const url = channelUrl(input);
  const page = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, redirect: 'error', signal: AbortSignal.timeout(15000) }).then(r => { if (!r.ok) throw new Error('The YouTube channel was unavailable.'); return r.text(); });
  const id = page.match(/"urlCanonical":"https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})/)?.[1] || page.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})/)?.[1] || page.match(/"channelId":"(UC[\w-]{22})"/)?.[1];
  if (!id) throw new Error('Could not resolve that channel. Use its channel ID or @handle.');
  return id;
}
export function channelUrl(source) {
  const input = source.trim();
  const candidate = input.startsWith('@') || !input.includes('/') && !input.includes(':')
    ? `https://www.youtube.com/@${input.replace(/^@/, '')}`
    : /^https?:\/\//i.test(input) ? input : `https://${input}`;
  let url;
  try { url = new URL(candidate); } catch { throw new Error('Use a YouTube channel URL, channel ID, or @handle.'); }
  if (url.protocol !== 'https:' || !['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname) || url.username || url.password || url.port || !/^\/(?:@[^/]+|channel\/UC[\w-]{22}|c\/[^/]+|user\/[^/]+)(?:\/(?:videos|featured|streams|shorts))?\/?$/.test(url.pathname)) {
    throw new Error('Use a YouTube channel URL, channel ID, or @handle.');
  }
  url.hostname = 'www.youtube.com';
  url.search = '';
  url.hash = '';
  return url.href;
}

export function feedVideos(xml, channelId, channelPageSize) {
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, entry]) => ({
    id: text(entry, 'yt:videoId'), title: text(entry, 'title'), channel: text(entry, 'name'), published: text(entry, 'published')
  })).filter(video => validVideo(video.id));
  const videos = entries
    .sort((a, b) => new Date(b.published) - new Date(a.published))
    .slice(0, channelPageSize)
    // The feed's <link> is self-closing, so build the URL from the id validated above.
    .map(video => ({ ...video, url: `https://www.youtube.com/watch?v=${video.id}` }));
  return { channelId, videos, hasMore: entries.length >= channelPageSize };
}

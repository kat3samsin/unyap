import { html } from './reader-page.mjs';
import { CaptionError, videoFor, resolveChannel, feedVideos, validVideo } from './youtube.mjs';
import { parseVtt } from './vtt.mjs';

const headers = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
const json = (data, status = 200) => Response.json(data, { status, headers });

function checkCaptionResponse(response) {
  if (response.status === 429) throw new CaptionError(429, response.headers.get('retry-after') || 60);
  if ([401, 403].includes(response.status)) throw new CaptionError(403);
  if (!response.ok) throw new CaptionError(503);
}

export async function captions(videoId) {
  if (!validVideo(videoId)) throw new Error('Invalid video ID.');
  const response = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'manual',
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({ videoId, context: { client: { clientName: 'ANDROID', clientVersion: '20.10.38', hl: 'en' } } }),
  });
  checkCaptionResponse(response);
  const player = await response.json();
  const status = player.playabilityStatus?.status;
  if (['LOGIN_REQUIRED', 'AGE_CHECK_REQUIRED', 'CONTENT_CHECK_REQUIRED', 'UNPLAYABLE'].includes(status)) throw new CaptionError(403);
  if (status !== 'OK') throw new CaptionError(503);
  const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const english = tracks.filter(track => /^en(-|$)/.test(track.languageCode));
  const track = english.find(track => track.kind !== 'asr') || english[0];
  if (!track) throw new CaptionError(404);
  const url = new URL(track.baseUrl);
  if (url.origin !== 'https://www.youtube.com' || url.pathname !== '/api/timedtext' || url.username || url.password) {
    throw new Error('Unexpected YouTube caption address.');
  }
  url.searchParams.set('fmt', 'vtt');
  const result = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(12000) });
  checkCaptionResponse(result);
  const lines = parseVtt((await result.text()).replaceAll('\r', ''));
  if (!lines.length) throw new CaptionError(503);
  return { lines };
}

async function channel(source) {
  const channelId = await resolveChannel(source);
  const response = await fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + channelId, {
    redirect: 'manual', signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error('YouTube feed was unavailable.');
  return { ...feedVideos(await response.text(), channelId, 15), hasMore: false };
}

export default {
  async fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    const reader = pathname === '/reader' || pathname === '/reader/';
    if (!reader && !pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
    if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
    if (reader) return new Response(html, {
      headers: { ...headers, 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'strict-origin-when-cross-origin',
        'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https://i.ytimg.com; connect-src 'self' wss://cast.spacefast.com https://api.openai.com https://api.anthropic.com; frame-src https://access.spacefast.com https://www.youtube-nocookie.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" },
    });
    try {
      const source = searchParams.get('source') || '';
      if (pathname === '/api/video') return json(await videoFor(source));
      if (pathname === '/api/channel') return json(await channel(source));
      if (pathname === '/api/transcript') return json(await captions(searchParams.get('videoId') || ''));
      return json({ error: 'Not found.' }, 404);
    } catch (error) {
      if (pathname === '/api/transcript') {
        if (error instanceof TypeError || error.name === 'TimeoutError') error = new CaptionError(502);
        if (error instanceof SyntaxError) error = new CaptionError(503);
        if (error instanceof CaptionError) {
          return Response.json(error.payload, { status: error.status, headers: { ...headers, ...error.headers } });
        }
      }
      if (error instanceof TypeError) console.warn('Worker request failed', pathname, /AbortSignal/.test(error.message) ? 'signal' : /redirect/i.test(error.message) ? 'redirect' : 'network');
      return json({ error: error.constructor === Error ? error.message : 'Could not complete the request. Check the link or settings and try again.' }, 400);
    }
  },
};

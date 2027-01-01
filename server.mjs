import { createServer } from 'node:http';
import { readFile, mkdir, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { CaptionError, videoFor, resolveChannel, feedVideos, validVideo } from './youtube.mjs';
export { channelUrl } from './youtube.mjs';
import { generateWithKey, summarize, cleanTranscript } from './reader-ai.mjs';
import { staticFileFor } from './static-files.mjs';
import { parseVtt } from './vtt.mjs';
import { checkRequest, securityHeaders } from './request-security.mjs';
import { chatgptConnection } from './chatgpt.mjs';

const exec = promisify(execFile);
const root = process.cwd();
const cache = join(root, '.cache');
const ytDlp = join(root, '.venv/bin/yt-dlp');
const ytDlpOptions = { timeout: 120000, maxBuffer: 2_000_000 };
const ytDlpArgs = ['--ignore-config', '--no-playlist', '--js-runtimes', `node:${process.execPath}`];
const channelPageSize = 10;
const mime = { '.woff2':'font/woff2', '.svg':'image/svg+xml', '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json' };
const send = (res, status, body, type='application/json', headers={}) => { res.writeHead(status, { 'content-type': type, ...headers }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
const privateNoStore = { 'cache-control': 'private, no-store, max-age=0', pragma: 'no-cache' };
const readJson = async req => {
  let body = '';
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 1_000_000) throw new Error('The request is too large.');
    body += chunk;
  }
  const payload = JSON.parse(body);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Send a JSON object.');
  return payload;
};
async function moreVideosFor(channelId, offset, execFileImpl = exec) {
  const { stdout } = await execFileImpl(ytDlp, [
    ...ytDlpArgs,
    '--flat-playlist',
    '--playlist-items', `${offset + 1}:${offset + channelPageSize + 1}`,
    '--extractor-args', 'youtubetab:approximate_date',
    '--dump-single-json',
    '--no-warnings',
    `https://www.youtube.com/channel/${channelId}/videos`,
  ], ytDlpOptions);
  const payload = JSON.parse(stdout);
  const entries = (payload.entries || []).filter(video => video && validVideo(video.id) && video.title);
  const videos = entries.slice(0, channelPageSize).map(video => ({
    id: video.id,
    title: video.title,
    channel: video.channel || payload.channel || payload.uploader || channelId,
    published: video.timestamp ? new Date(video.timestamp * 1000).toISOString() : null,
    url: `https://www.youtube.com/watch?v=${video.id}`,
  }));
  return { videos, hasMore: entries.length > channelPageSize };
}
export async function videosFor(source, offset = 0, { execFileImpl = exec } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) throw new Error('Invalid channel page.');
  const channelId = await resolveChannel(source);
  if (offset) return { channelId, ...await moreVideosFor(channelId, offset, execFileImpl) };
  let xml;
  try {
    xml = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, { redirect: 'error', signal: AbortSignal.timeout(15000) }).then(r => { if (!r.ok) throw new Error('YouTube feed was unavailable.'); return r.text(); });
  } catch {
    return { channelId, ...await moreVideosFor(channelId, 0, execFileImpl) };
  }
  return feedVideos(xml, channelId, channelPageSize);
}
export async function transcript(videoId, { cacheDirectory = cache, execFileImpl = exec, signal } = {}) {
  if (!validVideo(videoId)) throw new Error('Invalid video ID.');
  await mkdir(cacheDirectory, { recursive: true });
  const cachedTranscript = async () => {
    const files = (await readdir(cacheDirectory)).filter(name =>
      name.startsWith(`${videoId}.`) && /^en(?:-[\w-]+)?\.vtt$/.test(name.slice(videoId.length + 1))
    ).sort();
    for (const file of files) {
      const lines = parseVtt(await readFile(join(cacheDirectory, file), 'utf8'));
      if (lines.length) return lines;
    }
    return null;
  };
  const cached = await cachedTranscript();
  if (cached) return cached;
  // Avoid translated tracks when original English captions are available.
  const captionAttempts = [
    ['--write-auto-subs', '--sub-langs', 'en.*-orig'],
    ['--write-subs', '--sub-langs', 'en.*'],
    ['--write-auto-subs', '--sub-langs', 'en', '--sleep-subtitles', '60'],
  ];
  for (const captionArgs of captionAttempts) {
    let downloadError;
    try {
      await execFileImpl(ytDlp, [...ytDlpArgs, '--skip-download', ...captionArgs, '--sub-format', 'vtt', '--output', join(cacheDirectory, '%(id)s.%(ext)s'), `https://www.youtube.com/watch?v=${videoId}`], { ...ytDlpOptions, signal });
    } catch (error) {
      signal?.throwIfAborted();
      downloadError = error;
    }
    // One subtitle variant can fail after another has been saved successfully.
    const downloaded = await cachedTranscript();
    if (downloaded) return downloaded;
    if (downloadError) {
      const reason = `${downloadError.stderr || ''}\n${downloadError.message}`;
      if (/HTTP Error 429|Too Many Requests|rate.limit/i.test(reason)) throw new CaptionError(429);
      if (/private video|sign in|members.only|age.restricted|not available in your country|HTTP Error 403/i.test(reason)) throw new CaptionError(403);
      if (/timed? out|connection (?:reset|refused)|network is unreachable|name resolution|ENOTFOUND/i.test(reason)) throw new CaptionError(502);
      throw new CaptionError(503);
    }
  }
  throw new CaptionError(404);
}

const aiProviders = new Set(['openai', 'anthropic', 'codex', 'claude-session', 'chatgpt']);
const providerSignal = signal => AbortSignal.any([signal, AbortSignal.timeout(120000)]);

function codexAccountId(accessToken, tokens) {
  if (tokens.account_id) return tokens.account_id;
  const payload = JSON.parse(Buffer.from(accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
  return payload['https://api.openai.com/auth']?.chatgpt_account_id;
}

async function generateWithClaudeSession(model, instructions, sourceText, maxTokens, task, signal) {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  if (!token) throw new Error('No Claude Code session was found. Run claude setup-token, then restart this reader.');
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    redirect: 'error',
    signal: providerSignal(signal),
    headers: {
      'content-type': 'application/json', authorization: `Bearer ${token}`, 'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true', 'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14',
      'user-agent': 'claude-cli/2.1.2 (external, cli)', 'x-app': 'cli',
    },
    body: JSON.stringify({ model: model || 'claude-sonnet-4-5', max_tokens: maxTokens, system: [{ type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." }, { type: 'text', text: instructions }], messages: [{ role: 'user', content: sourceText }] }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`Claude ${task} request failed. Check your provider settings and try again.`);
  const output = payload.content?.map(block => block.text || '').join('');
  if (!output) throw new Error(`Claude returned no ${task}.`);
  return output;
}

async function generateWithCodex(model, instructions, sourceText, task, signal) {
  let auth;
  try { auth = JSON.parse(await readFile(join(homedir(), '.codex/auth.json'), 'utf8')).tokens; } catch { throw new Error('No Codex session was found. Open Codex and sign in first.'); }
  const accountId = codexAccountId(auth.access_token, auth);
  if (!auth.access_token || !accountId) throw new Error('Your Codex session is incomplete. Sign in to Codex again.');
  const response = await fetch('https://chatgpt.com/backend-api/codex/responses', {
    method: 'POST',
    redirect: 'error',
    signal: providerSignal(signal),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.access_token}`, 'chatgpt-account-id': accountId, 'openai-beta': 'responses=experimental', originator: 'codex_cli_rs' },
    body: JSON.stringify({ model: model || 'gpt-5.6-luna', instructions, input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: sourceText }] }], store: false, stream: true, reasoning: { effort: 'medium', summary: 'auto' } }),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Codex ${task} request failed. Check your session and try again.`);
  let output = '';
  for (const line of body.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    try {
      const event = JSON.parse(line.slice(6));
      if (event.type === 'response.output_text.delta') output += event.delta || '';
      if (event.type === 'response.completed' && event.response?.output_text) output = event.response.output_text;
    } catch {}
  }
  if (!output) throw new Error(`Codex returned no ${task}.`);
  return output;
}

async function generateText({ provider, apiKey, model, instructions, sourceText, maxTokens = 500, task = 'response', signal }) {
  signal.throwIfAborted();
  if (!aiProviders.has(provider) || !sourceText || (!['codex', 'claude-session', 'chatgpt'].includes(provider) && !apiKey)) {
    throw new Error('Choose a provider, add its API key when needed, and load a transcript first.');
  }
  const outputLimit = Math.max(1, Math.min(Number(maxTokens) || 500, 8000));
  if (provider === 'chatgpt') return chatgptConnection.generate({ model, instructions, input: sourceText, signal: providerSignal(signal) });
  if (provider === 'codex') return generateWithCodex(model, instructions, sourceText, task, signal);
  if (provider === 'claude-session') return generateWithClaudeSession(model, instructions, sourceText, outputLimit, task, signal);
  return generateWithKey({ provider, apiKey, model, instructions, sourceText, maxTokens, task, signal: providerSignal(signal) });
}

export function createReaderServer({ chatgpt = chatgptConnection } = {}) {
  let activeRequests = 0;
  return createServer({ requestTimeout: 30000, headersTimeout: 10000 }, async (req, res) => {
  for (const [name, value] of Object.entries(securityHeaders)) res.setHeader(name, value);
  let counted = false;
  let cancellation;
  const cancel = () => { if (!res.writableEnded) cancellation?.abort(); };
  try {
    const rejection = checkRequest(req);
    if (rejection) return send(res, rejection.status, { error: rejection.error }, 'application/json', { ...privateNoStore, ...rejection.headers });
    const url = new URL(req.url, 'http://localhost');
    const aiAction = ['/api/summarize', '/api/focus-cleanup'].includes(url.pathname);
    const chatgptAction = ['/api/chatgpt/sign-in', '/api/chatgpt/cancel', '/api/chatgpt/disconnect'].includes(url.pathname);
    if (req.method !== (aiAction || chatgptAction ? 'POST' : 'GET')) return send(res, 405, { error: 'Method not allowed.' }, 'application/json', { allow: aiAction || chatgptAction ? 'POST' : 'GET' });
    if (aiAction || url.pathname === '/api/chatgpt/sign-in' || url.pathname === '/api/transcript') {
      cancellation = new AbortController();
      req.once('aborted', cancel);
      res.once('close', cancel);
    }
    if (url.pathname.startsWith('/api/')) {
      for (const [name, value] of Object.entries(privateNoStore)) res.setHeader(name, value);
      if (activeRequests >= 4) return send(res, 429, { error: 'The reader is busy. Try again shortly.', reason: 'busy' });
      activeRequests++;
      counted = true;
    }
    if (url.pathname === '/api/chatgpt/session') return send(res, 200, await chatgpt.session());
    if (url.pathname === '/api/chatgpt/models') return send(res, 200, { models: await chatgpt.models() });
    if (chatgptAction) {
      await readJson(req);
      if (url.pathname === '/api/chatgpt/cancel') { chatgpt.cancel(); return send(res, 200, await chatgpt.session()); }
      if (url.pathname === '/api/chatgpt/disconnect') return send(res, 200, await chatgpt.disconnect());
      return send(res, 200, await chatgpt.signIn(cancellation.signal));
    }
    if (url.pathname === '/api/channel') return send(res, 200, await videosFor(url.searchParams.get('source') || '', Number(url.searchParams.get('offset') || 0)));
    if (url.pathname === '/api/video') {
      return send(res, 200, await videoFor(url.searchParams.get('source') || ''));
    }
    if (url.pathname === '/api/transcript') {
      const videoId = url.searchParams.get('videoId') || '';
      return send(res, 200, { lines: await transcript(videoId, { signal: cancellation.signal }) });
    }
    if (url.pathname === '/api/summarize' && req.method === 'POST') {
      return send(res, 200, { summary: await summarize(await readJson(req), cancellation.signal, generateText) });
    }
    if (url.pathname === '/api/focus-cleanup' && req.method === 'POST') {
      return send(res, 200, await cleanTranscript(await readJson(req), cancellation.signal, generateText));
    }
    const staticFile = staticFileFor(url.pathname);
    if (!staticFile) return send(res, 404, 'Not found', 'text/plain');
    const path = join(root, staticFile);
    const data = await readFile(path);
    res.writeHead(200, { 'content-type': mime[extname(path)] || 'application/octet-stream' });
    res.end(data);
  } catch (error) {
    if (res.destroyed) return;
    if (error instanceof CaptionError) return send(res, error.status, error.payload, 'application/json', error.headers);
    const message = error instanceof TypeError || error instanceof SyntaxError || error.code || error.stderr
      ? 'The request could not be completed. Check the link or settings and try again.'
      : error.message;
    send(res, 400, { error: message });
  } finally {
    req.removeListener('aborted', cancel);
    res.removeListener('close', cancel);
    if (counted) activeRequests--;
  }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major !== 24 || minor < 21) {
    console.error('Unyap requires Node.js 24.21.0 or a newer Node.js 24 release. Run nvm use before starting.');
    process.exitCode = 1;
  } else {
    const host = '127.0.0.1';
    createReaderServer().listen(4173, host, () => console.log(`Unyap is running at http://${host}:4173`));
  }
}

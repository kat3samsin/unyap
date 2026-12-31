import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const out = 'dist/hosted/';
await mkdir(out, { recursive: true });
const read = path => readFile(path, 'utf8');
const write = (path, contents) => writeFile(out + path, contents);
for (const file of ['index.html', 'style.css', 'favicon.svg', 'vidreader.png', 'login.js']) {
  await copyFile('landing/' + file, out + file);
}
for (const file of ['reader.css', 'tokens.css']) await copyFile(file, out + file);
await copyFile('vtt.mjs', out + 'vtt.mjs');
// Workers support manual redirects. The callers reject non-2xx responses.
await write('youtube.mjs', (await read('youtube.mjs')).replaceAll("redirect: 'error'", "redirect: 'manual'"));
await copyFile('focus-cleanup.mjs', out + 'focus-cleanup.js');
const browserAI = (await read('reader-ai.mjs'))
  .replace("'./focus-cleanup.mjs'", "'./focus-cleanup.js'")
  .replace("'x-api-key': apiKey", "'x-api-key': apiKey, 'anthropic-dangerous-direct-browser-access': 'true'");
if (!browserAI.includes('anthropic-dangerous-direct-browser-access')) throw new Error('Check the Claude browser request.');
await write('reader-ai.js', browserAI);
await copyFile('hosted/handler.mjs', out + 'handler.mjs');
await copyFile('hosted/player.js', out + 'player.js');
await copyFile('hosted/sf.jsonc', out + 'sf.jsonc');
const html = (await read('index.html'))
  .replace('href="./reader.css', 'href="/reader.css')
  .replace('<script src="./preferences-init.js"></script>', '')
  .replace(/<script src="\.\/app.js[^"]*"><\/script>/, '<script src="/bootstrap.js?v=session-check"></script>')
  .replace('Make yourself comfortable.', '<span id="account-name">Guest · Queue saved in this tab only</span> · <a id="account-link" href="/__spacefast/sign-in?return=/reader/">Sign in with Spacefast</a>')
  .replace(/<option value="chatgpt">.*?(?=<option value="anthropic">)/, '')
  .replace(/<div id="chatgpt-account"[\s\S]*?(?=<label id="summary-key-wrap")/, '')
  .replace('placeholder="Not needed for Codex or Claude sessions" /></label>', `aria-describedby="api-key-notice" /></label>
        <p class="helper" id="api-key-notice">VidReader keeps your key in memory until you sign out, refresh or close this page. When you use AI, your browser sends the key and transcript directly to OpenAI or Anthropic. Scripts on this page, including Spacefast’s, can access your key.</p>`)
  .replace('Nothing is sent until you choose an AI action. ', '');
if (!html.includes('id="account-link"') || !html.includes('id="api-key-notice"') || html.includes('value="chatgpt"')) throw new Error('Check the hosted settings markup.');
await write('reader-page.mjs', 'export const html = ' + JSON.stringify(html) + ';\n');
const app = (await read('app.js'))
  .replace('let youtubeApiPromise;', '')
  .replace(/function youtubeAPI\(\)[\s\S]*?(?=async function readyVideoPlayer)/, '')
  .replace('  const api = await youtubeAPI();', '')
  .replace("function openSummarySettings(panel = 'reading') {", "async function openSummarySettings(panel = 'reading') {\n  if (!await checkSession()) return;")
  .replace(/    const response = await fetch\(.\/api\/transcript[\s\S]*?    transcript = payload.lines;/, `    const lines = await hostedTranscript(selected.id);
    if (request !== transcriptRequest) return;
    transcript = lines;`)
  .replace(/  chatgpt: \[\],[\s\S]*?(?=  anthropic:)/, '')
  .replace(/  if \(!models.length\) \{[\s\S]*?\n  \}\n/, '')
  .replace(/  if \(provider === 'chatgpt' && .*\n/, '')
  .replace("(provider === 'chatgpt' ? '' : '<option value=\"custom\">Custom model…</option>')", "'<option value=\"custom\">Custom model…</option>'")
  .replaceAll("|| 'chatgpt'", "|| 'anthropic'")
  .replace(/  document.querySelector\('#chatgpt-account'\).*\n/, '')
  .replace(/  if \(provider === 'chatgpt'\) refreshChatGPT\(\);[\s\S]*?(?=async function summarizeVideo)/, '}\n')
  .replaceAll("!['codex', 'claude-session', 'chatgpt'].includes(provider) && !apiKey", '!apiKey')
  .replace(/    const response = await fetch\('\/api\/summarize', .*?body: JSON.stringify\((.*)\) \}\);[\s\S]*?(?=    saveDistillation)/,
    '    const payload = { summary: await summarize($1, AbortSignal.timeout(25000), generate) };\n')
  .replace(/    const response = await fetch\('\/api\/focus-cleanup', \{[\s\S]*?body: JSON.stringify\((\{[\s\S]*?\})\),\n[\s\S]*?(?=    if \(payload.cleanupVersion)/,
    '    const payload = await cleanTranscript($1, AbortSignal.timeout(25000), generate);\n');
if (!app.includes('await hostedTranscript(selected.id)') || !app.includes('await summarize(') || !app.includes('await cleanTranscript(')
  || !app.includes('await checkSession()') || /youtubeAPI|iframe_api|\/api\/(chatgpt|summarize|focus-cleanup)/.test(app)) throw new Error('Check the hosted reader integration.');
await write('app.js', [
  "import * as api from './player.js';",
  "import { summarize, cleanTranscript } from './reader-ai.js';",
  'export function start(localStorage, sessionStorage, hostedTranscript, checkSession, generate) {', app, '}',
].join('\n'));
await write('bootstrap.js', [
  '(async () => {', await read('hosted/account.js'), await read('preferences-init.js'),
  "const { start } = await import('/app.js?v=session-check');",
  'start(localStorage, keyStorage, hostedTranscript, checkSession, generate);',
  "})().catch(() => { document.querySelector('#video-helper').textContent = 'Could not open the reader. Reload to try again.'; });",
].join('\n'));

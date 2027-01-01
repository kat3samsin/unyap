# Unyap

**Less yap. More reading.**

Paste a public YouTube link to read its English captions. Follow channels, save videos for later, or jump to a moment by selecting a timestamp.

[Try Unyap](https://unyap.space.fast/reader/) · [Run locally](#run-locally)

![Unyap showing the reading queue and a sample Distill article.](docs/vidreader.png)

- **Focus** groups the full transcript into paragraphs.
- **Raw** shows the original captions line by line.
- **Distill** uses your AI provider to explain the main idea and the details behind it.

You can read captions without an account or an API key. For guests, the hosted app saves your queue, video size and playback position for each video in this tab only. If you run Unyap locally or sign in with Spacefast, Unyap remembers them in this browser across visits.

## Run locally

Unyap requires Python 3.11 or later and Node.js 24.21.0 or a newer Node.js 24 release. These commands use Git and [nvm](https://github.com/nvm-sh/nvm).

```sh
git clone https://github.com/kat3samsin/unyap.git
cd unyap
nvm install
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip setuptools
.venv/bin/python -m pip install --require-hashes -r requirements.txt
npm ci
npm start
```

Open http://127.0.0.1:4173. `yt-dlp` and its Python dependencies are pinned with hashes in `requirements.txt`. Node supplies its JavaScript runtime.

## When captions fail

Unyap retries a temporary YouTube error once. If YouTube limits requests, wait for the countdown before you try again. You can still play the video, open it on YouTube or read a saved summary.

Choose **Paste transcript** to use your own text. You can include timestamps like `1:23` on a separate line or before the words. Select **Use transcript** to read it. Unyap marks the video as read only after it has text. Choose an AI action to send the text to your provider.

Each tab keeps up to eight recent transcripts, including pasted text, as space allows. The local server also keeps downloaded captions on disk. Pasted text stays out of that disk cache.

## Import YouTube subscriptions

Use the **+** button beside **Read video**, then choose **Subscriptions CSV**. Export YouTube subscriptions from [Google Takeout](https://takeout.google.com/settings/takeout/custom/youtube), unzip the archive, and select `subscriptions.csv`. Unyap previews the channel count and skips channels you already follow. Choose **Import subscriptions** to save them in this browser and load their videos. Large imports fetch one channel at a time.

## Local access

Unyap runs on `127.0.0.1:4173` without a login. It accepts connections from the local machine and rejects network clients. Keep it local because its optional integrations use the server owner's credentials. Host and origin checks remain enabled.

## Optional AI

### Hosted app

When you choose an AI action, your browser sends your API key and transcript directly to OpenAI or Anthropic. Unyap keeps your key only in memory until you sign out, refresh or close the page. Scripts on the page, including Spacefast’s, can access your key.

### Local app

Open **Settings → AI**, choose **My ChatGPT account**, then select **Continue with ChatGPT**. Complete sign-in and allow plan usage in your browser. Eligible accounts can use their ChatGPT plan without an API key. Available models load after connection. **Disconnect ChatGPT** signs out of this app; **Manage usage** opens your ChatGPT usage settings.

The connection stays on this computer in `~/.config/vidreader`, encrypted with a key in the OS credential store. macOS uses Keychain, Windows uses Credential Manager, and Linux requires an unlocked Secret Service. Sign-in stops if secure storage is unavailable. It does not use or change your saved Codex login.

This sign-in flow is for the local app. Remotely hosted deployments need separate OpenAI access. Claude remains available through its API-key option. See [OpenAI's local-app guide](https://developers.openai.com/siwc/token-sharing-open-source) and the [DevKit provenance and license](vendor/README.md).

AI actions run only when you choose one. API keys entered in settings stay in the browser's session storage, stored separately for each provider, and are sent to the local server for that provider's request. Session providers use the server owner's existing local credentials. Closing or reloading the tab cancels pending AI requests and stops subsequent cleanup chunks.

## Check and share the source

```sh
npm test
npm run export:public
```

The export command creates a source folder and `.tar.gz` archive under `dist/` using an explicit file list. Share that archive. It excludes `.env.local`, caption caches, virtual environments, browser captures, local agent tooling, design archives, and private planning files.

Run a secret scan on each generated source folder before publishing, for example with Gitleaks. Rebuild the export after changing the source. See [SECURITY.md](SECURITY.md) for security boundaries and dependency checks.

Before publishing, choose a project license. For a GitHub release, enable private vulnerability reporting in the repository's security settings once it is public. No project license has been selected.

# minuteca desktop

[Leer en español](README.es.md)

The minuteca app for Mac and Windows ([ADR 0005](../docs/adr/0005-desktop-app-and-local-transcription.md), [design](../docs/design/desktop-app.md)). It adds "Transcribir en esta computadora": local models transcribe the meeting, so the audio goes to no AI provider and costs nothing per minute.

It works in one of two modes, chosen in Settings, "Dónde se guardan tus reuniones" ([ADR 0009](../docs/adr/0009-desktop-local-mode.md), [design](../docs/design/desktop-local-mode.md)):

- **En esta computadora** (the default from 0.1.4, without an account): the app runs the core's own server on `127.0.0.1` and keeps meetings, audio and keys in its data folder (`local/`). Providers get the audio only with the person's own key and permission; a local language model (Ollama, LM Studio) can name voices and write minutes. "Subir a mi cuenta" sends a chosen meeting to the cloud account, once connected in Settings.
- **Mi cuenta en la nube:** the window shows the person's minuteca server (minuteca.lzno.app by default) after an email sign-in. An app already signed in keeps this mode when it updates.

## Install

Download it from [minuteca.lzno.app/descargar](https://minuteca.lzno.app/descargar) or from this repo's [releases](https://github.com/lzno-labs/minuteca/releases). The app checks the releases at start and every 6 hours, downloads a new version in the background and installs it when you restart it (on Mac, from 0.1.3, by replacing itself until it carries a Developer ID signature: ADR 0008). Settings shows the version and "Buscar actualizaciones".

- **Mac:** open the `.dmg` for your Mac (`arm64` for Apple chips, `x64` for Intel) and drag minuteca to Applications. Until the app carries a Developer ID signature, macOS blocks it the first time: open it once, then System Settings, Privacy & Security, "Open Anyway".
- **Windows:** run `minuteca-windows-x64.exe`. It is not signed yet, so SmartScreen warns once: "More info", "Run anyway". Updates the app downloads itself do not warn.

In the cloud mode, the first sign-in asks for an email link; open it on the same computer and choose "Abrir en la app de minuteca". The first local transcription downloads the models once (about 700 MB). Needs about 1.5 GB of disk and 8 GB of RAM.

## Publish a version

Actions, `desktop`, "Run workflow" with a version higher than the last release (for example `0.1.2`). It builds both platforms on GitHub-hosted runners and publishes the release `v0.1.2` with the installers and the update feeds (`latest.yml`, `latest-mac.yml`). Without a version it only builds them as artifacts.

## Develop

```sh
npm ci --prefix desktop
npm run build                                                      # the web app, which the local mode serves
npm --prefix desktop start                                         # local mode (MINUTECA_MODE=cloud for the other)
MINUTECA_SERVER=http://localhost:8787 npm --prefix desktop start   # cloud mode against `npm start` in the repo root
npm --prefix desktop run dist                                      # installer for this platform
```

- `app/main.ts`: the mode, the local server (`src/server/serve.ts`), the window (only its server, no Node in the page), the token (OS keychain via `safeStorage`, added to that server's requests only), `minuteca://` sign-in links, and the local transcription job.
- `app/preload.ts`: the bridge the web sees as `window.minutecaDesktop` (`mode`, `setMode`, `setLocalOptions`, `requestLink`, `transcribe`, `cancel`, models and updates).
- `app/decode-preload.ts`: a hidden window decodes audio with Chromium's own decoders (no ffmpeg shipped).
- `app/engine-worker.ts`: the engine (`engine/`) in a utility process, so the window never freezes.
- `config.json` in the app's data folder keeps the mode, the local port and options, and the cloud server (`{"server": "https://…"}`, or `MINUTECA_SERVER`; default `https://minuteca.lzno.app`).
- `build.mjs` copies the web build (`../dist`) and `../migrations` next to the bundle: run `npm run build` in the repo root first.

## Transcribe a meeting from the command line

The same engine as a command, to compare it with a cloud provider on real meetings. Needs Node 22.18 or newer; WebM recordings need ffmpeg (`brew install ffmpeg`); on a Mac, M4A, MP3 and WAV also work without it.

```sh
npm ci --prefix desktop
npm run local:transcribe -- ~/Downloads/meeting.m4a --compare ~/Downloads/meeting.txt
```

- Models download once (about 700 MB, pinned Hugging Face revisions, checked by SHA-256) into `~/.cache/minuteca/models` (`--models` or `MINUTECA_MODELS` to change it). The app uses the same folder.
- It writes `meeting.local.txt` and `meeting.local.json` next to the audio. `--compare` takes the TXT export of the same meeting, a minuteca JSON transcript or a raw Deepgram answer and prints how alike words and voices are.
- `--threshold`: lower it (0.4) if two people came out as one voice, raise it (0.6) if one person came out as several.
- `--model`: `parakeet-v3` (default), `whisper-turbo`, `whisper-small` or `whisper-base`. In the app, Settings shows the same models with a recommendation for the computer (ADR 0007).

## Models and credits

- NVIDIA Parakeet TDT 0.6B v3 (CC-BY-4.0), speech to text in 25 languages including Spanish.
- OpenAI Whisper large-v3 turbo, small and base (MIT), optional, ONNX exports by the sherpa-onnx project.
- pyannote segmentation 3.0 (MIT) and WeSpeaker ResNet34-LM trained on VoxCeleb (CC-BY-4.0), to tell voices apart.
- All run through [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0) inside [Electron](https://www.electronjs.org) (MIT).

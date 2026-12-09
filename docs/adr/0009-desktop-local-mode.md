# ADR-0009: The desktop app works on its own, without an account

- **Status:** Accepted (PRD scope change approved by the owner, 2026-12-09)
- **Date:** 2026-12-09
- **Supersedes:** ADR-0005 in part: the window no longer always loads the person's minuteca server, and keys no longer always live on that server (the rest of ADR-0005 stands)
- **Author:** founding agent (claude)

## Context

ADR-0005 made the desktop app a window onto the person's minuteca server: sign-in by email, meetings, audio, keys and minutes on the server (Cloudflare in the hosted version), and only the speech model on the computer. The owner wants the desktop app to give as much privacy as possible: no account, the person's own keys (Deepgram, Claude, Gemini) or local models, nothing kept in the cloud unless they choose it, and the cloud only to share meetings between the desktop app and the web.

The open core already runs on any machine (ADR-0001): Node, SQLite, files on disk, keys encrypted with a key of the server. Electron 44 ships Node 24, whose `node:sqlite` works (checked 2026-12-09).

## Options

1. **The core inside the app.** The app runs the same server the self-hosting guide uses, on the computer, and shows the same web interface from it.
2. **A second, local-only interface** (React state in IndexedDB, providers called from the page). The keys would sit in the page, and every feature would be written twice.
3. **Keep the cloud only, with fewer copies** (delete audio after transcribing). Done separately as an option for cloud users; it does not remove the account.

## Decision

Option 1, as a mode next to the cloud one.

- **Two modes, chosen in Settings:**
  - "En esta computadora" is the default for new installs.
  - "Mi cuenta en la nube" is how the app works today.
  - An app that is signed in to the cloud keeps that mode when it updates, so nothing disappears from view.
  - Switching restarts the app in the other mode; each keeps its own meetings.
- **The local server:**
  - The main process runs the core's Node server on `127.0.0.1`, on a fixed port remembered per computer (the first free one from a small range), so the page's storage (settings, the recording backup) stays put across launches.
  - Every `/api` request needs a bearer token made for this install and kept with Electron `safeStorage`. Only the app's own window gets it, through the same header injection as the cloud mode.
  - Requests whose `Host` is not that address are refused. Browsers and other programs on the computer cannot read the meetings.
- **Data on the computer** (in the app's data folder):
  - the SQLite database, the audio files and the provider answers;
  - the key vault's key is generated once and kept with `safeStorage` (where the system offers no encryption, in a file only this user can read, like the database), so keys are encrypted on disk, as on the server.
  - One local person, created by the app. There is no email, sign-in, access list or hosted keys.
- **Providers called from the computer:**
  - Deepgram, AssemblyAI and OpenAI get the bytes from the app and are asked for the result (`providerAudio: "upload"`), since they cannot reach the computer.
  - Claude, Gemini, ChatGPT and OpenRouter are called as before, with the person's own keys.
  - Parakeet and Whisper still run in the engine process (ADR-0007).
- **A local language model for minutes:** the person can point the local mode at Ollama or LM Studio (an address and a model). On a server only the administrator may set that address, to keep people from making the server fetch any URL. Here the person is the administrator of their own computer.
- **Retention:** local meetings stay until the person deletes them. An option deletes them after 30 days, as in the cloud.
- **The web interface** is built into the app (it is no longer loaded from the server in this mode). It updates with the app (ADR-0006, ADR-0008).

## Consequences

- In local mode nothing reaches minuteca's servers. The audio only leaves the computer towards a provider the person chose, with their own key, and only after their permission (ADR-0002).
- **No sync:** each mode has its own meetings. From local mode the person can send a chosen meeting to their cloud account, one way, with its audio, transcript, names and minutes (`PUT /api/meetings/:id/import`; docs/design/desktop-local-mode.md, phase 2).
- **Backups are the person's own:** "Descargar todos mis datos" gives a JSON file. A lost computer is lost data.
- The app grows by the web build, a few MB.
- iPhone recordings still go to the cloud.
- Revisit for full two-way sync, or if Electron's Node stops shipping a working `node:sqlite`.

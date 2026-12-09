# Design: the desktop app on its own (local mode)

- **Issue:** owner request, 2026-12-09 ("privacy: audio kept in no account, own keys or local models, the cloud only to share")
- **Status:** Built (phase 1)
- **Author:** founding agent (claude)
- **Touches:** people's data (where it lives), keys, AI (local language model)

## Goal

A person installs the desktop app and uses all of minuteca without creating an account: record or import, transcribe with Deepgram (their key), Parakeet or Whisper, name the voices and write minutes with Claude, Gemini (their key) or a local model, and keep everything on their computer. The cloud account stays available for those who want their meetings on the web and the phone.

## Relevant ADRs

ADR-0009 (this decision), ADR-0005 (desktop app, engine), ADR-0007 (local speech models), ADR-0001 (the core runs on any machine), ADR-0002 (providers, permission per provider), ADR-0004 (language models, `runLlm()`).

## Phase 1 (this change)

- **Core:**
  - `serve()` moves from `src/server/node.ts` to `src/server/serve.ts`, so the CLI server and the desktop app start the same server. It takes the migrations folder, since the app carries its own copy.
  - New options: retention 0 means "keep"; a local mode, which skips email sign-in and the access list and is returned by `/api/me` as `localMode`; the folder of the web build; and checking `Host` against the configured origin.
- **Desktop main process:**
  - It reads `mode` from the app's config file. Absent, it is "local" unless a cloud session is stored.
  - In local mode it starts the server on `127.0.0.1` (port from 47615 to 47635, the one used last first), with the database, files and vault key in `userData/local/`.
  - It creates the local person and a bearer token on first launch (64 hex characters, like every session token), injects the token into the window's requests, and loads the local origin.
  - The token and the vault key are kept with `safeStorage`; where the system offers no encryption (Linux without a keyring), in a file only this user can read. A file that no longer opens is kept aside, never overwritten.
  - Changing mode restarts the app. The local language model and the 30 day option apply at once, without a restart.
- **Bridge:** `mode()` (the mode, the cloud server and the local options), `setMode("local" | "cloud")` and `setLocalOptions({ llmUrl, llmModel, deleteAfterDays })`.
- **Web:**
  - Settings, "Dónde se guardan tus reuniones", only in the desktop app: the two modes, what each means, and the switch.
  - In local mode: the local model fields and the 30 day option; no sign-out, access list or hosted minutes; "Se elimina el…" only when retention is on.
- **Build:** the desktop package includes the web build. Its version comes from the same core commit.

## Phase 2 (next)

"Subir esta reunión a mi cuenta" from a local meeting: one way, chosen per meeting.

## Alternatives considered

See ADR-0009: a second interface, or a cloud-only answer.

## Risks and safeguards

- **Other programs on the computer:** loopback only, `Host` checked, and a bearer token the page never sees. Without it, every `/api` route answers 401.
- **Keys:** encrypted in the database with a key kept by the operating system (`safeStorage`), never shown again, never sent anywhere but their provider.
- **Data loss:** local data is not backed up by minuteca. Settings says so, and "Exportar todo" still works.
- **AI:** the same permission per provider and the same labels as in the cloud. The local model runs where the person decided.

## Testing and rollout

- **Core tests:** local mode without sign-in, retention 0, and `Host` checking.
- **Desktop tests:** mode choice and the token, as pure helpers.
- **Electron run under xvfb:**
  - local mode starts without an account;
  - importing a file and transcribing it with Whisper works;
  - minutes come from a fake local model;
  - nothing is requested from minuteca.lzno.app;
  - switching to the cloud mode shows the sign-in.
- **Ships in desktop 0.1.4.** Rollback: the previous release; local data stays in its folder.

## Found while building

- Electron copies errors across the bridge with their message only, so `err.code` never reached the page: local transcription errors showed a generic message and "cancelled" was not recognized. The app already puts the code in the message; the web now reads it there (`bridgeErrorCode`).
- The Electron run (2026-12-09, Linux under xvfb) passed every item above: local origin on port 47615, Whisper base in 5 s for 20 s of audio, minutes from a fake local model, 401 without the token and 421 for another host name, the same port and meetings on the next launch, the sign-in after switching to the cloud, and, from the first page load on, no request from the window to any host but the local one.

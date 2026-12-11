# Design: the desktop app on its own (local mode)

- **Issue:** owner request, 2026-12-09 ("privacy: audio kept in no account, own keys or local models, the cloud only to share")
- **Status:** Built (phases 1 and 2)
- **Author:** founding agent (claude)
- **Touches:** people's data (where it lives), keys, AI (local language model)

## Goal

A person installs the desktop app and uses all of minuteca without creating an account: record or import, transcribe with Deepgram (their key), Parakeet or Whisper, name the voices and write minutes with Claude, Gemini (their key) or a local model, and keep everything on their computer. The cloud account stays available for those who want their meetings on the web and the phone.

## Relevant ADRs

ADR-0009 (this decision), ADR-0005 (desktop app, engine), ADR-0007 (local speech models), ADR-0001 (the core runs on any machine), ADR-0002 (providers, permission per provider), ADR-0004 (language models, `runLlm()`).

## Phase 1: the app on its own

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

## Phase 2: chosen meetings to the cloud account

"Subir a mi cuenta" copies one local meeting to the person's cloud account, one way, on request. Nothing else leaves the computer.

- **Connecting the account from local mode:** Settings, "Tu cuenta en la nube". It is the same email link as the cloud mode (ADR-0003, the app's own secret). The window stays on the local server. The main process keeps the cloud session apart from the local token and uses it only to send meetings. "Desconectar" signs that session out.
- **The mode stays put:** the first launch saves the mode it chose, so a cloud session made to send meetings does not turn a local app into a cloud one.
- **Sending a meeting:** from the meeting's "Más" menu, after a dialog that says what is copied, to which account, and that it is deleted there after the cloud's retention. The main process then:
  1. creates the meeting in the cloud with the same id (`POST /api/meetings`, which returns it if it is already there);
  2. uploads the audio (`PUT /audio`);
  3. sends the transcript, voice names and every version of the minutes to a new route, `PUT /api/meetings/:id/import`.
- **The new route:**
  - It accepts only a meeting that is not transcribed yet.
  - The transcript must come from a known provider or this computer. Minutes must come from a known language model, at most 30 versions (the most anyone keeps); the account keeps the newest its person keeps (docs/design/minutes-chat.md).
  - It records no usage, starts no automatic steps, and applies the "delete the cloud audio" option.
  - A second upload answers 409 `already_uploaded`. One cut halfway is finished: the audio already there is not sent again.
- **When the audio stays here:** when it is larger than the cloud accepts (95 MB on Cloudflare), or when the account deletes audio once transcribed. The texts still go, and the message says why. A meeting not transcribed yet goes with its audio only, so the cloud can transcribe it, or not at all if the audio cannot go.
- **Not in this design:** two-way sync, and bringing cloud meetings down to the computer (ADR-0009 says when to revisit).

## Alternatives considered

See ADR-0009: a second interface, or a cloud-only answer.

## Risks and safeguards

- **Other programs on the computer:** loopback only, `Host` checked, and a bearer token the page never sees. Without it, every `/api` route answers 401.
- **Keys:** encrypted in the database with a key kept by the operating system (`safeStorage`), never shown again, never sent anywhere but their provider.
- **Data loss:** local data is not backed up by minuteca. Settings says so, and "Descargar todos mis datos" still works.
- **AI:** the same permission per provider and the same labels as in the cloud. The local model runs where the person decided.
- **Sending to the cloud:** only one meeting at a time, only on request, after a dialog that names the account and the retention. The cloud session never reaches the window; the local token never reaches the cloud.
- **Network:** providers are called from the app's own Node runtime, which does not follow a system proxy. People behind a proxy that blocks direct connections should use the cloud mode.

## Testing and rollout

- **Core tests:** local mode without sign-in, retention 0, and `Host` checking.
- **Desktop tests:** mode choice, options and what to send for a meeting (`uploadPlan`), as pure helpers.
- **Core tests for phase 2:** `tests/server/import.test.ts` covers the import route, its limits and other people's meetings.
- **Electron run under xvfb:**
  - local mode starts without an account;
  - importing a file and transcribing it with Whisper works;
  - minutes come from a fake local model;
  - nothing is requested from minuteca.lzno.app;
  - switching to the cloud mode shows the sign-in.
- **Ships in desktop 0.1.4.** Rollback: the previous release; local data stays in its folder.

## Found while building

- Electron copies errors across the bridge with their message only, so `err.code` never reached the page: local transcription errors showed a generic message and "cancelled" was not recognized. The app already puts the code in the message; the web now reads it there (`bridgeErrorCode`).
- The phase 2 Electron run (2026-12-09) used a local server as the cloud, and it passed:
  - "Subir a mi cuenta" before connecting leads to Settings;
  - the email link connects the account while the window stays local;
  - the cloud copy kept the transcript, the renamed voice, the minutes and the same audio bytes;
  - a second upload said it was already there;
  - a meeting not transcribed went with its audio only;
  - "Desconectar" removed the session and left the local meetings alone;
  - a local app with a cloud session stayed local after a restart, and a signed-in 0.1.3 app stayed in the cloud.
- The phase 1 Electron run (2026-12-09, Linux under xvfb) passed every item above: local origin on port 47615, Whisper base in 5 s for 20 s of audio, minutes from a fake local model, 401 without the token and 421 for another host name, the same port and meetings on the next launch, the sign-in after switching to the cloud, and, from the first page load on, no request from the window to any host but the local one.

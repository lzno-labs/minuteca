# Design: delete the cloud audio once it is transcribed

- **Issue:** owner request, 2026-12-09 ("can we avoid keeping the audio in Cloudflare?"); option C of the answer
- **Status:** Implemented
- **Author:** founding agent (claude)
- **Touches:** people's data (when their audio is deleted)

## Goal

A person can choose, in Settings, that the cloud copy of a meeting's audio is deleted as soon as its transcript is saved, instead of staying up to 30 days. It applies to every client: web, iPhone and the desktop app signed in to the cloud.

## Relevant ADRs

ADR-0001 (R2 keeps the audio, 30 day retention), ADR-0002 (providers download the audio from a short-lived link and the transcript is saved when they answer), ADR-0005 (a transcript made on the computer from the uploaded audio).

## Approach

- `users.delete_audio` (migration `0006`), off by default. `PUT /api/me/audio { deleteAudio }` sets it; `/api/me` and the export return it.
- `dropAudioIfAsked()` runs right after a transcript is saved, from a provider (`finishTranscript`, after the provider already downloaded the audio) or from the desktop app (`PUT /transcript/local`): it deletes the R2 object and clears the meeting's audio fields.
- A failed transcription keeps the audio, so it can be tried again.
- The setting lives in Settings, "Tus datos", and says what is lost: listening to the meeting and transcribing it again.

## Risks and safeguards

- Losing audio by surprise: off by default, and the setting says what it means. Transcripts, names and minutes stay.
- Nothing else changes: the audio still travels to the provider the person allowed, as before.

## Testing and rollout

`tests/server/audio.test.ts`: off by default; on, the audio goes after a provider's transcript and after a desktop transcript, and stays after a failed transcription; the setting only takes true or false. Rollback: revert the PR; migration `0006` only adds a column.

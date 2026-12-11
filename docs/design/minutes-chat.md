# Design: asking for changes to the minutes as a conversation

- **Issue:** owner request, 2026-12-11 ("«Pedir cambios a la minuta» more like a chat: ask for changes step by step, the model says what it changed, then ask for more as a conversation; a setting for whether each request saves a new version, and how many versions are kept at most, so the history is not endless")
- **Status:** Accepted (approved by the owner on 2026-12-11; built as described, with the notes under "As built")
- **Author:** founding agent (claude)
- **Touches:** AI (more requests per meeting, earlier turns sent as context), data (a conversation stored with each meeting, a per person version cap)

## Goal

1. The box «Pedir cambios a la minuta» becomes a conversation under the minutes.
   - The person asks; the model changes the minutes and answers in one to three sentences what it changed, or why it could not.
   - The next request builds on the earlier ones ("aún más corto", "eso no, vuelve a poner a Ana").
   - A question that asks for no change ("¿qué dijo Ana del presupuesto?") gets an answer and leaves the minutes as they are.
2. Two settings, per person, in Settings, AI minutes:
   - **Save each change as a new version:** on by default.
   - **Versions kept per meeting:** 5, 10 (default), 20 or 30. Past the cap, the oldest goes.

Out of scope:
- Sending the conversation to the cloud when a local meeting is uploaded (phase 2 of ADR-0009): the minutes versions go, the conversation stays on the computer.
- Prompt caching (see Alternatives).

## Relevant ADRs

- **ADR-0004:** `runLlm()` stays the only path to a model, with the same permission per provider, the person's own key, the 10 requests per minute limit and the usage ledger. Chat turns are the existing `revise` purpose.
- **ADR-0001:** a turn is one request that waits for the model, as revisions do today. It holds no CPU while it waits, so it fits Workers Free.
- **ADR-0009:** the desktop app's local mode runs the same server on SQLite. The migration and the conversation work there unchanged.
- No ADR changes: same provider path, same storage, one more table.

## Approach

### Data (migration `0008`)

- `minutes_chat`: `id`, `meeting_id`, `minutes_id` (the version the request was about), `result_id` (the version it produced or changed; null for an answer only), `part` (the section heading, for a part ask), `request`, `reply`, `provider`, `model`, `created_at`.
  - Ordered by `id`. The newest 50 turns per meeting are kept.
  - Deleted with the meeting, its minutes and its transcript.
- `users.minutes_new_version` (0 or 1, default 1) and `users.minutes_keep` (default 10). `PUT /me/llm` accepts `{ newVersion, keep }`, with `keep` one of 5, 10, 20, 30. `/me` returns both in `llm`.
- The fixed `MAX_MINUTES_VERSIONS = 10` becomes the person's `keep`. It applies to every new version, generated or from a change.
  - Pruning removes the oldest versions first, never the one just made.
  - A turn whose version was pruned still shows its text, with "that version is no longer kept".

### Server

- `POST /meetings/:id/minutes/:version/revise` stays, for the whole minutes and for a part. It returns `{ minutes, turn }`, and the meeting JSON gains `minutesChat` (the turns, oldest first).
- **Prompt:**
  - It carries the transcript, the minutes being changed, the part if any, and the last 10 turns (request and reply only, never old minutes texts) inside `<conversacion>`. Then comes the new request in `<pedido>`.
  - The model answers `<respuesta>` with the short reply, then `<minuta>` with the whole changed minutes (or `<parte>` with the changed section), or no `<minuta>` when nothing changes.
  - An answer without the tags is read as the minutes, as today, with a generic reply ("Listo, apliqué el cambio."), so weaker local models still work.
- **Where a change lands:**
  - With **new version** on, the result is a new version: same `provider` and `model` as its source, `revised_with` set to the reviser, `edited` set.
  - With it off, the version is changed in place with undo (the last 5), as today.
  - Hand edits always stay in place with undo: they are not part of the conversation.
- `409 minutes_changed` still guards a part whose text moved meanwhile.

### Web

- **Chat under the minutes** (replaces the box):
  - The person's turns on the right; the model's on the left, labelled with the provider.
  - Each model turn says what it did and offers "Ver esta versión" (new version), or "Deshacer" (changed in place, last turn only).
  - Enter sends, Shift+Enter makes a new line. While waiting, a model bubble shows "Ajustando con Claude…".
  - The provider choice stays next to the input.
  - The conversation belongs to the meeting. A request applies to the version on screen.
- **Part asks** («Pedir un cambio en esta parte») keep their place in each section, and also appear in the conversation, labelled with the section.
- **Versions:**
  - Up to 3 versions stay as tabs, as today.
  - With more, the tabs become a compact selector ("Versión 7 de 7 · ajustada a tu pedido, 10:42") with previous and next buttons, so 30 versions do not fill the screen.
- **Settings** (the AI minutes group): a card «Al pedir cambios» with the checkbox and the cap, each with one line of explanation.

## Alternatives considered

- **Keep revisions in place and only show the conversation:** that was the design of 2026-11-11, chosen so revisions would not push out the versions kept for comparing models. The owner now wants each change kept as a version, with the cap in the person's hands. The setting keeps both behaviours.
- **Prompt caching** (Anthropic): every turn sends the transcript again, as revisions do today. Caching it would cut the cost of follow-ups, but needs a split between a fixed context and the changing request in every adapter. Revisit if the usage ledger shows chats getting expensive.
- **Sending the old minutes texts as history:** large, and the current text already carries the result. Requests and replies are enough for the model to follow the thread.
- **One conversation per version:** switching versions would hide the thread. One per meeting reads like a single conversation, which is what the owner described.

## Risks and safeguards

- **Money:** a chat invites more requests. The person's own key pays each one, as today. The limit of 10 requests per minute stays, and the usage ledger shows them.
- **AI and honesty:** every model turn names the provider; the minutes keep their AI note, naming who revised them.
- **Data:**
  - Requests and replies are stored with the meeting, deleted with it, and included in "download all my data".
  - Nothing new leaves: the same transcript goes to the same provider the person allowed.
- **Prompt injection:**
  - The transcript, the minutes and earlier turns stay inside delimiters, declared as content.
  - Only the text inside `<pedido>` is an instruction.
  - A reply is shown as text, never rendered as Markdown with links.
- **Storage:** at most 30 versions of a few tens of KB per meeting, and 50 turns. This is far from the free plan's limits.

## Testing and rollout

- **Server tests:**
  - replies with and without tags, and an answer only;
  - a new version or a change in place, per the setting;
  - the cap per person (oldest first, never the new version);
  - 50 turns kept;
  - the conversation deleted with the meeting and included in the export;
  - settings validated and returned in `/me`;
  - the usage ledger.
- **Web tests:** the version selector labels.
- **Manual check:** checked in the desktop app and in a browser against a fake model.
- **Rollback:** revert the PR. Migration `0008` only adds a table and columns.

## As built

- The conversation also goes when the last version of the minutes is deleted: with no minutes left, it is about nothing on screen.
- A meeting sent from the desktop app may bring up to 30 versions (the most anyone keeps); the account keeps the newest its person keeps.
- The same text back from the model, give or take blank lines at the ends, counts as no change: the turn is an answer only.
- A reply left unclosed ends where `<minuta>` or `<parte>` starts, and Markdown left outside a reply is read as the text, so a model that half follows the format still works.
- "Deshacer" shows on the last turn while nothing changed that version since; after it, the turn offers "Ver esta versión" like the others.

# ADR-0010: Open sign-up, sign-in codes and deleting an account

- **Status:** Accepted
- **Date:** 2026-12-10
- **Supersedes:** ADR-0003
- **Author:** claude

## Context

ADR-0003 limited minuteca to an access list managed by admins: the email link, the iOS recorder's PKCE flow and Face ID. The hosted version at minuteca.lzno.app is now open to anyone, and the iOS recorder goes to people outside the family through a public TestFlight link. Three needs follow:

- **New people** need an account without an admin.
- **App Review** cannot read our emails, so it needs another way to sign in.
- **People can delete their account themselves.** Costa Rica's Ley 8968 (suppression) asks for it, and App Store guideline 5.1.1 asks it of any app that creates accounts.

Lzno's transcription credit must stay capped, and so must the free storage plan (R2 holds 10 GB).

## Options

1. **Keep the access list and add people on request.** No new code, but every new person waits for the owner.
2. **Open sign-up behind a setting, with caps enforced in code** (chosen).
3. **Passwords or Sign in with Apple** for strangers. More to secure, and the email link already proves the address.

## Decision

Option 2. Everything in ADR-0003 stands, with these changes.

### Sign-up

- `MINUTECA_SIGNUP=open` gives an account to any email that proves it owns its inbox through the link or the code. The default is `closed`, ADR-0003's access list, which suits self-hosting.
- The account is marked `signup = 1`.
- An admin can still remove someone. A removed person cannot sign in even when sign-up is open.
- Adding a person who signed up moves them onto the access list (`signup = 0`).

### Hosted keys

- `HostedKeys.allowance(user)` replaces `allowed` and `monthlyCapSeconds` (still accepted).
- It names a pool shared by several people, the pool's monthly cap and an optional cap per person.
- `startTranscription()` checks both before the call. It answers `hosted_person_cap` or `hosted_cap` with 429.
- The usage ledger records the pool. It has no foreign key, so deleting an account does not give its minutes back to the pool.
- The open core ships no hosted keys. Lzno's split lives in `pro/`.

### Sign-in codes

- Every sign-in email carries the link and an 8-digit code. Both are valid for 30 minutes and used once.
- The code is for when the email was read on another device.
- Only `SHA-256(link hash + code)` is stored.
- Each link takes 5 wrong codes and then stops working. Rate limits apply per IP and per email.
- Only the newest link of an email and client takes codes.
- Apps still send their verifier with the code (`POST /api/auth/code`), so a code read over someone's shoulder does not open their recorder.

### Reviewers' account

- `MINUTECA_REVIEW_EMAIL` with a secret `MINUTECA_REVIEW_CODE` of at least 12 characters signs in with that code and gets no email.
- It is an ordinary signed-up account, with the same caps.
- Rotating the secret ends further sign-ins.

### Deleting an account

- `DELETE /api/me`, confirmed by typing the email, deletes every meeting with its audio and transcripts, the keys, the sessions, pending sign-in links and the user row.
- Running provider jobs are asked to forget their copy.
- The usage ledger keeps minutes per month without the email, for 13 months, for the caps and the yearly view.
- Signing up again starts an empty account.

### Storage and legal links

- `MINUTECA_SIGNUP_AUDIO_MB` caps stored audio per person who signed up (507 `storage_full`).
- `MINUTECA_AUDIO_STORAGE_MB` caps the whole server (503 `server_full`, worth trying again later).
- `MINUTECA_PRIVACY_URL` and `MINUTECA_TERMS_URL` are linked from the sign-in screens and Settings. `GET /api/info` gives them, and the sign-up mode, before there is a session.

## Consequences

- **Strangers' data:** the hosted version now keeps data from people outside the family. Its privacy notice and terms of use must be published before sign-up opens there.
- **Cost:** a pool cannot exceed its cap. A person can delete and recreate their account to reset their own cap, but not the pool's.
- **Codes vs. links:** 8 digits with 5 tries per link and per-email limits is slower to guess than the link itself, but weaker. The link stays the main way in.
- **Review account risk:** it is a permanent door with a known email. Its code is a Worker secret, and the account sees only what it records.
- **Updates on other clients:** apps without the code field (desktop 0.1.4, the first recorder builds) keep working with the link.

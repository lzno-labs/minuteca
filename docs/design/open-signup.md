# Design: open sign-up with a free hour, codes, and deleting an account

- **Issue:** owner request, 2026-12-10: open minuteca as a service, so anyone can use it ("que todos puedan usarlo"). The owner chose 1 free hour per person per month, and the iPhone recorder for the public too.
- **Status:** Implemented
- **Author:** claude
- **Touches:** people's data (accounts of strangers, deletion), security (sign-in), money (hosted transcription), AI (who may use Lzno's keys)

## Goal

On a server with `MINUTECA_SIGNUP=open`, anyone signs in with their email and gets an account.

- **Free hour:** they transcribe up to a set amount each month with the server's hosted keys. After that, they use their own key or the desktop app's local mode.
- **Family unaffected:** the access list (the owner's family at minuteca.lzno.app) keeps its own allowance, and strangers cannot use it up.
- **Deleting an account:** anyone can delete their account from the web or the recorder.
- **App Review:** a reviewer can sign in to the recorder without reading our email.

## Relevant ADRs

- ADR-0003, superseded by ADR-0010 (this change): email link, PKCE for apps, access list.
- ADR-0001: Workers, D1 and R2 on the free plan. R2 holds 10 GB, hence the storage caps.
- ADR-0002: providers behind `startTranscription()`, the only function that spends.
- ADR-0009: the desktop local mode has no sign-in, so nothing here applies to it.

## Approach

- **Migration `0007`:** `users.signup`, `usage.pool`, `login_tokens.code_hash` and `attempts`. Only columns are added: `users` cannot be rebuilt, because dropping it would cascade into meetings.
- **Sign-up:** `canSignIn()` and `userForEmail()` accept new emails when sign-up is open, and never removed ones. `Store.addSignup()` creates the row with `signup = 1`. Admins see "Se registró por su cuenta" with a button that adds the person to the list.
- **Allowances:**
  - `HostedKeys.allowance(user) → {pool, poolSeconds, personSeconds?}`.
  - `hostedRemaining()` gives the pool's and the person's seconds left. `startTranscription()` refuses with `hosted_person_cap` first, then `hosted_cap`, and books usage with its pool.
  - `/api/me` shows `hosted: {scope: "person" | "pool", remainingSeconds, capSeconds}`, and Settings says "Te quedan X de tus 60 min gratis".
  - The older `allowed()` with `monthlyCapSeconds` still works, as a pool counting every hosted minute and booked as `members`, so the core can deploy before `pro/` changes.
- **Codes:**
  - The email carries the link and `1234 5678`. The code's hash is salted with the link's hash.
  - `POST /api/auth/code {email, code, client, verifier?}` checks the newest valid link of that email and client. It counts wrong codes and drops the link at 5, then uses the link once.
  - Web: a cookie session. Apps: the bearer token, only with the verifier.
  - The web sign-in screen, the desktop app (new IPC `desktop:signInWithCode`) and the recorder show a code field after the email is sent.
- **Reviewers:** with `MINUTECA_REVIEW_EMAIL` and `MINUTECA_REVIEW_CODE` set, the link request for that email creates the link row but sends nothing, and the fixed code signs in.
- **Deleting an account:**
  - `DELETE /api/me {email}`. For each meeting: forget a running job, delete the audio and the raw answer, delete the rows. Then keys, sessions, sign-in links and the user.
  - The web asks the person to type their email, clears this browser's local copies and shows "Tu cuenta y todos sus datos se borraron".
  - The recorder does the same and deletes its recordings on the iPhone.
- **Storage:** `PUT /audio` checks the person's stored audio (signed-up people only) and the server's, leaving out the audio being replaced.
- **Legal links:**
  - `GET /api/info {signup, privacyUrl, termsUrl, localMode}` is open without a session.
  - The web sign-in screen says "Al continuar aceptas los términos de uso y el aviso de privacidad" and links both. Settings links them too.

### Lzno's settings (in `pro/minuteca`, not here)

| Who | Pool | Pool cap per month | Cap per person |
| --- | --- | --- | --- |
| Access list (the family) | `members` | 20 h | none |
| People who signed up | `signups` | 10 h | 1 h |

Storage caps: 1 GB of audio per signed-up person, 9 GB for the server.

## Risks and safeguards

- **Runaway cost:** caps live in code, in the one function that spends, and are tested. 10 h a month is about 5 to 10 USD of Deepgram's prepaid credit at most. Operaciones watches the credit (`PRESUPUESTO.md`).
- **Abuse of the free hour:** new emails or deleted and recreated accounts reset only the person's cap, never the pool's. Admins can remove an account. Sign-in emails are rate limited, and Resend's free plan refuses past its daily limit rather than charging.
- **Guessing codes:** 8 digits, 5 tries per link, links limited per email per minute, and the newest link only. Apps also need their verifier.
- **Strangers' recordings:** they record other people. The terms of use make them responsible for consent. Retention stays 30 days, and the delete-audio option stays.
- **Deleting by mistake:** the email must be typed, and the dialog says it cannot be undone and points to the export.
- **Old clients:** links work as before, and the code field shows only where the client supports it.

## Testing and rollout

- **Tests:** `tests/server/signup.test.ts` covers:
  - closed and open sign-up, removed people, adding a sign-up to the list;
  - codes: web, app with verifier, newest link only, 5 tries;
  - the review account, deleting an account, the storage caps, pools and the cap per person, and the minutes of deleted accounts.
- **Rollout:**
  1. Merge the core. Nothing changes on minuteca.lzno.app while `MINUTECA_SIGNUP` stays `closed`.
  2. The owner approves the privacy notice and terms (empresa, `legal/minuteca/`).
  3. The empresa PR then sets `MINUTECA_SIGNUP=open` and the allowances.
- **Rollback:** `MINUTECA_SIGNUP=closed` closes sign-up and keeps existing accounts. Migration `0007` only adds columns.

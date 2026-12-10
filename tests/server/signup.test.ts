// Open sign-up, sign-in codes, the reviewers' account, account deletion and storage caps (docs/adr/0010-open-signup.md).
import { afterEach, describe, expect, it } from "vitest";
import { toBase64Url, sha256 } from "../../src/server/crypto.ts";
import { signInCode } from "../../src/server/app.ts";
import type { HostedKeys } from "../../src/server/transcription.ts";
import { ADMIN, setup } from "./helpers.ts";

let t: ReturnType<typeof setup>;
afterEach(() => t?.cleanup());

const OPEN = { MINUTECA_SIGNUP: "open" };
const json = (o: unknown) => JSON.stringify(o);
const codeIn = (text: string) => /: (\d{4} \d{4})\n/.exec(text)![1]!;

/** Lzno's shape: the access list shares 20 minutes, people who signed up share 10, 4 each. */
const pools: HostedKeys = {
  key: (p) => (p === "deepgram" ? "hosted-deepgram-key" : undefined),
  allowance: (u) => (u.signup ? { pool: "signups", poolSeconds: 600, personSeconds: 240 } : { pool: "members", poolSeconds: 1200 }),
};

async function verifierPair() {
  const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  return { verifier, challenge: toBase64Url(await sha256(verifier)) };
}

describe("sign-up", () => {
  it("stays closed by default: no email, no account", async () => {
    t = setup();
    const r = await t.fetch("/api/auth/link", { method: "POST", body: json({ email: "nadie@example.org" }) });
    expect(r.status).toBe(200);
    expect(t.mails).toHaveLength(0);
    expect(await (await t.fetch("/api/info")).json()).toEqual({ signup: "closed", privacyUrl: null, termsUrl: null, localMode: false });
  });

  it("when open, the first sign-in creates the account, marked as a sign-up", async () => {
    t = setup({ env: { ...OPEN, MINUTECA_PRIVACY_URL: "https://lzno.app/minuteca/privacidad", MINUTECA_TERMS_URL: "javascript:alert(1)" } });
    expect(await (await t.fetch("/api/info")).json()).toMatchObject({ signup: "open", privacyUrl: "https://lzno.app/minuteca/privacidad", termsUrl: null });
    const cookie = await t.signIn("nueva@example.org");
    const me = await (await t.fetch("/api/me", { cookie })).json();
    expect(me).toMatchObject({ email: "nueva@example.org", role: "member", signup: true, signupOpen: true, hosted: null });
    // Admins see them apart, and adding them moves them onto the access list.
    const admin = await t.signIn(ADMIN);
    const users = (await (await t.fetch("/api/users", { cookie: admin })).json()).users;
    expect(users.find((u: { email: string }) => u.email === "nueva@example.org")).toMatchObject({ signup: true, addedBy: null });
    const after = (await (await t.fetch("/api/users", { method: "POST", cookie: admin, body: json({ email: "nueva@example.org", role: "member" }) })).json()).users;
    expect(after.find((u: { email: string }) => u.email === "nueva@example.org")).toMatchObject({ signup: false, addedBy: ADMIN });
  });

  it("keeps out people an admin removed, even when open", async () => {
    t = setup({ env: OPEN });
    await t.signIn("molesta@example.org");
    const admin = await t.signIn(ADMIN);
    await t.fetch("/api/users/molesta%40example.org", { method: "DELETE", cookie: admin });
    const before = t.mails.length;
    await t.fetch("/api/auth/link", { method: "POST", body: json({ email: "molesta@example.org" }) });
    expect(t.mails).toHaveLength(before);
  });
});

describe("sign-in codes", () => {
  it("are 8 digits", () => {
    for (let i = 0; i < 50; i++) expect(signInCode()).toMatch(/^\d{8}$/);
  });

  it("sign in on the web with the code from the email, once", async () => {
    t = setup({ env: OPEN });
    await t.fetch("/api/auth/link", { method: "POST", body: json({ email: "ana@example.org" }) });
    const code = codeIn(t.mails.at(-1)!.text);
    const r = await t.fetch("/api/auth/code", { method: "POST", body: json({ email: "Ana@Example.org ", code }) });
    expect(r.status).toBe(200);
    const cookie = r.headers.get("set-cookie")!.split(";")[0]!;
    expect((await (await t.fetch("/api/me", { cookie })).json()).email).toBe("ana@example.org");
    // The link went with it.
    const again = await t.fetch("/api/auth/code", { method: "POST", body: json({ email: "ana@example.org", code }) });
    expect(again.status).toBe(400);
    const token = /t=([0-9a-f]{64})/.exec(t.mails.at(-1)!.text)![1]!;
    expect((await t.fetch("/api/auth/session", { method: "POST", body: json({ token }) })).status).toBe(400);
  });

  it("need the newest email, and stop after five wrong tries", async () => {
    t = setup({ env: OPEN });
    await t.fetch("/api/auth/link", { method: "POST", body: json({ email: "ana@example.org" }) });
    const old = codeIn(t.mails.at(-1)!.text);
    await t.fetch("/api/auth/link", { method: "POST", body: json({ email: "ana@example.org" }) });
    const code = codeIn(t.mails.at(-1)!.text);
    if (old !== code) expect((await t.fetch("/api/auth/code", { method: "POST", body: json({ email: "ana@example.org", code: old }) })).status).toBe(400);
    const wrong = code === "00000000" ? "11111111" : "00000000";
    for (let i = 0; i < 5; i++) {
      const r = await t.fetch("/api/auth/code", { method: "POST", body: json({ email: "ana@example.org", code: wrong }) });
      expect((await r.json()).error).toBe("code_invalid");
    }
    // The newest link is gone; the older one still stands, and its code works.
    const r = await t.fetch("/api/auth/code", { method: "POST", body: json({ email: "ana@example.org", code }) });
    expect(r.status).toBe(400);
    if (old !== code) expect((await t.fetch("/api/auth/code", { method: "POST", body: json({ email: "ana@example.org", code: old }) })).status).toBe(200);
  });

  it("need the app's verifier too", async () => {
    t = setup({ env: OPEN });
    const { verifier, challenge } = await verifierPair();
    await t.fetch("/api/auth/link", { method: "POST", body: json({ email: "ana@example.org", client: "app", challenge }) });
    const code = codeIn(t.mails.at(-1)!.text);
    const stolen = await t.fetch("/api/auth/code", { method: "POST", headers: { Origin: "null" }, body: json({ email: "ana@example.org", code, client: "app", verifier: "x".repeat(43) }) });
    expect(stolen.status).toBe(400);
    await t.fetch("/api/auth/link", { method: "POST", body: json({ email: "ana@example.org", client: "app", challenge }) });
    const r = await t.fetch("/api/auth/code", { method: "POST", headers: { Origin: "null" }, body: json({ email: "ana@example.org", code: codeIn(t.mails.at(-1)!.text), client: "app", verifier }) });
    expect(r.status).toBe(200);
    const { token } = await r.json();
    expect((await t.fetch("/api/me", { bearer: token })).status).toBe(200);
  });

  it("the reviewers' account gets no email and signs in with its fixed code", async () => {
    t = setup({ env: { MINUTECA_REVIEW_EMAIL: "revision@lzno.app", MINUTECA_REVIEW_CODE: "1234-5678-9012" } });
    const { verifier, challenge } = await verifierPair();
    await t.fetch("/api/auth/link", { method: "POST", body: json({ email: "revision@lzno.app", client: "app", challenge }) });
    expect(t.mails).toHaveLength(0);
    const r = await t.fetch("/api/auth/code", { method: "POST", headers: { Origin: "null" }, body: json({ email: "revision@lzno.app", code: "1234 5678 9012", client: "app", verifier }) });
    expect(r.status).toBe(200);
    // Too short a code turns the account off.
    t.cleanup();
    t = setup({ env: { MINUTECA_REVIEW_EMAIL: "revision@lzno.app", MINUTECA_REVIEW_CODE: "123" } });
    await t.fetch("/api/auth/link", { method: "POST", body: json({ email: "revision@lzno.app" }) });
    expect(t.mails).toHaveLength(0);
    expect((await t.fetch("/api/auth/code", { method: "POST", body: json({ email: "revision@lzno.app", code: "123" }) })).status).toBe(400);
  });
});

describe("deleting an account", () => {
  it("needs the email typed, then takes meetings, audio, keys and sessions", async () => {
    t = setup({ env: OPEN });
    const cookie = await t.signIn("ana@example.org");
    await t.meetingWithAudio(cookie);
    await t.fetch("/api/keys/deepgram", { method: "PUT", cookie, body: json({ key: "good-key-123456789012345" }) });
    expect((await t.fetch("/api/me", { method: "DELETE", cookie, body: json({ email: "otra@example.org" }) })).status).toBe(400);
    const r = await t.fetch("/api/me", { method: "DELETE", cookie, body: json({ email: "ANA@example.org" }) });
    expect(r.status).toBe(200);
    expect((await t.fetch("/api/me", { cookie })).status).toBe(401);
    const rows = await t.db.all("SELECT * FROM meetings");
    expect(rows).toHaveLength(0);
    expect(await t.db.all("SELECT * FROM provider_keys")).toHaveLength(0);
    expect(await t.db.all("SELECT * FROM users WHERE email = 'ana@example.org'")).toHaveLength(0);
    // A new account can be created with the same email.
    const again = await t.signIn("ana@example.org");
    expect((await (await t.fetch("/api/meetings", { cookie: again })).json()).meetings).toEqual([]);
  });

  it("deletes the audio file itself", async () => {
    t = setup({ env: OPEN });
    const cookie = await t.signIn("ana@example.org");
    await t.meetingWithAudio(cookie);
    const [m] = await t.db.all<{ audio_key: string }>("SELECT audio_key FROM meetings");
    expect(await t.deps.files.get(m!.audio_key)).not.toBeNull();
    await t.fetch("/api/me", { method: "DELETE", cookie, body: json({ email: "ana@example.org" }) });
    expect(await t.deps.files.get(m!.audio_key)).toBeNull();
  });
});

describe("storage caps", () => {
  it("per person who signed up, and for the whole server", async () => {
    t = setup({ env: { ...OPEN, MINUTECA_SIGNUP_AUDIO_MB: "1", MINUTECA_AUDIO_STORAGE_MB: "2" } });
    const ana = await t.signIn("ana@example.org");
    await t.meetingWithAudio(ana, undefined, 700_000);
    await expect(t.meetingWithAudio(ana, undefined, 400_000)).rejects.toThrow(/413.*storage_full/);
    // Replacing a meeting's own audio does not count it twice.
    const id = crypto.randomUUID();
    await t.meetingWithAudio(ana, id, 300_000);
    await expect(t.meetingWithAudio(ana, id, 340_000)).resolves.toBe(id);
    // The access list has no personal cap, but the server's still holds.
    const admin = await t.signIn(ADMIN);
    await t.meetingWithAudio(admin, undefined, 1_000_000);
    await expect(t.meetingWithAudio(admin, undefined, 200_000)).rejects.toThrow(/507.*server_full/);
  });
});

describe("hosted allowances", () => {
  it("cap each person who signed up and their pool, apart from the access list", async () => {
    t = setup({ env: OPEN, hosted: pools });
    const consent = (cookie: string) => t.fetch("/api/me/consents", { method: "PUT", cookie, body: json({ provider: "deepgram", granted: true }) });
    const transcribe = async (cookie: string) => {
      const id = await t.meetingWithAudio(cookie);
      return t.fetch(`/api/meetings/${id}/transcribe`, { method: "POST", cookie, body: json({ provider: "deepgram" }) });
    };
    const people = [];
    for (const email of ["a@example.org", "b@example.org", "c@example.org"]) {
      const cookie = await t.signIn(email);
      await consent(cookie);
      people.push(cookie);
    }
    const [a, b, c] = people as [string, string, string];
    // 120 s per meeting: two fit in a person's 240 s, the third does not.
    expect((await transcribe(a)).status).toBe(200);
    expect((await transcribe(a)).status).toBe(200);
    const third = await transcribe(a);
    expect(third.status).toBe(429);
    expect((await third.json()).error).toBe("hosted_person_cap");
    expect((await (await t.fetch("/api/me", { cookie: a })).json()).hosted).toEqual({ scope: "person", remainingSeconds: 0, capSeconds: 240 });
    // The pool (600 s) runs out before c's own allowance does.
    expect((await transcribe(b)).status).toBe(200);
    expect((await transcribe(b)).status).toBe(200);
    expect((await transcribe(c)).status).toBe(200);
    const pool = await transcribe(c);
    expect(pool.status).toBe(429);
    expect((await pool.json()).error).toBe("hosted_cap");
    expect((await (await t.fetch("/api/me", { cookie: c })).json()).hosted).toEqual({ scope: "person", remainingSeconds: 0, capSeconds: 240 });
    // The access list has its own pool.
    const admin = await t.signIn(ADMIN);
    await consent(admin);
    expect((await transcribe(admin)).status).toBe(200);
    expect((await (await t.fetch("/api/me", { cookie: admin })).json()).hosted).toEqual({ scope: "pool", remainingSeconds: 1080, capSeconds: 1200 });
  });

  it("keep counting a deleted account's minutes in its pool", async () => {
    t = setup({ env: OPEN, hosted: pools });
    const a = await t.signIn("a@example.org");
    await t.fetch("/api/me/consents", { method: "PUT", cookie: a, body: json({ provider: "deepgram", granted: true }) });
    const id = await t.meetingWithAudio(a);
    await t.fetch(`/api/meetings/${id}/transcribe`, { method: "POST", cookie: a, body: json({ provider: "deepgram" }) });
    await t.fetch("/api/me", { method: "DELETE", cookie: a, body: json({ email: "a@example.org" }) });
    const b = await t.signIn("b@example.org");
    expect((await (await t.fetch("/api/me", { cookie: b })).json()).hosted).toEqual({ scope: "person", remainingSeconds: 240, capSeconds: 240 });
    const [row] = await t.db.all<{ s: number }>("SELECT SUM(seconds) AS s FROM usage WHERE pool = 'signups'");
    expect(row!.s).toBe(120);
  });
});

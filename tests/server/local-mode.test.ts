import { afterEach, describe, expect, it } from "vitest";
import { ensureLocalPerson, LOCAL_EMAIL, setLocalLlm, setRetentionDays } from "../../src/server/serve.ts";
import { setup } from "./helpers.ts";

let t: ReturnType<typeof setup>;
afterEach(() => t?.cleanup());

const TOKEN = "a".repeat(64);
const BAD_TOKEN = "not-a-session-token";
const json = (body: unknown) => JSON.stringify(body);

/** The desktop app's own server (docs/adr/0009-desktop-local-mode.md). */
function local(retention = "0") {
  t = setup({ env: { MINUTECA_LOCAL_MODE: "1", MINUTECA_RETENTION_DAYS: retention } });
  return ensureLocalPerson(t.deps.store, TOKEN, t.deps.now());
}

describe("desktop local mode", () => {
  it("opens with the app's token, without sign-in, as its one admin", async () => {
    await local();
    await ensureLocalPerson(t.deps.store, TOKEN, t.deps.now());
    const me = await (await t.fetch("/api/me", { bearer: TOKEN })).json();
    expect(me).toMatchObject({ email: LOCAL_EMAIL, role: "admin", localMode: true, retentionDays: 0 });
    expect((await t.fetch("/api/me")).status).toBe(401);
    expect((await t.fetch("/api/me", { bearer: "b".repeat(64) })).status).toBe(401);
    const link = await t.fetch("/api/auth/link", { method: "POST", body: json({ email: "ana@example.org" }) });
    expect(link.status).toBe(403);
    expect((await link.json()).error).toBe("local_mode");
    expect(t.mails).toHaveLength(0);
    await expect(ensureLocalPerson(t.deps.store, BAD_TOKEN, t.deps.now())).rejects.toThrow(/64 hex/);
  });

  it("answers only requests addressed to its own host", async () => {
    await local();
    const other = await t.fetch("/api/me", { bearer: TOKEN, headers: { Host: "evil.example:8787" } });
    expect(other.status).toBe(421);
    expect((await t.fetch("/health", { headers: { Host: "evil.example" } })).status).toBe(421);
    expect((await t.fetch("/health")).status).toBe(200);
  });

  it("keeps meetings until they are deleted, and can switch to 30 days", async () => {
    await local();
    const id = crypto.randomUUID();
    const m = await (await t.fetch("/api/meetings", { method: "POST", bearer: TOKEN, body: json({ id, title: "Junta", date: new Date().toISOString(), duration: 60 }) })).json();
    expect(m.expiresAt).toBeNull();
    t.advance(400 * 86_400_000);
    await t.fetch("/api/meetings", { method: "POST", bearer: TOKEN, body: json({ id: crypto.randomUUID(), title: "Otra", date: new Date().toISOString(), duration: 60 }) });
    expect((await (await t.fetch(`/api/meetings/${id}`, { bearer: TOKEN })).json()).expiresAt).toBeNull();

    await setRetentionDays(t.deps, 30);
    const later = await (await t.fetch(`/api/meetings/${id}`, { bearer: TOKEN })).json();
    expect(Date.parse(later.expiresAt) - Date.parse(m.createdAt)).toBe(30 * 86_400_000);
    expect((await (await t.fetch("/api/me", { bearer: TOKEN })).json()).retentionDays).toBe(30);
    const fresh = await (await t.fetch("/api/meetings", { method: "POST", bearer: TOKEN, body: json({ id: crypto.randomUUID(), title: "Nueva", date: new Date().toISOString(), duration: 60 }) })).json();
    expect(Date.parse(fresh.expiresAt) - Date.parse(fresh.createdAt)).toBe(30 * 86_400_000);

    await setRetentionDays(t.deps, 0);
    expect((await (await t.fetch(`/api/meetings/${id}`, { bearer: TOKEN })).json()).expiresAt).toBeNull();
  });

  it("turns a local language model on and off without restarting", async () => {
    await local();
    const ids = async () => (await (await t.fetch("/api/me", { bearer: TOKEN })).json()).llm.providers.map((p: { id: string }) => p.id);
    expect(await ids()).not.toContain("local");
    setLocalLlm(t.deps, "http://127.0.0.1:11434/v1", "qwen3:8b");
    const on = (await (await t.fetch("/api/me", { bearer: TOKEN })).json()).llm.providers.find((p: { id: string }) => p.id === "local");
    expect(on).toMatchObject({ needsKey: false, defaultModel: "qwen3:8b" });
    setLocalLlm(t.deps, "", "");
    expect(await ids()).not.toContain("local");
  });

  it("is off on an ordinary server, which keeps answering any host", async () => {
    t = setup();
    expect((await t.fetch("/health", { headers: { Host: "minuteca.example.org" } })).status).toBe(200);
    const cookie = await t.signIn();
    const me = await (await t.fetch("/api/me", { cookie })).json();
    expect(me.localMode).toBe(false);
    expect(me.retentionDays).toBe(30);
  });
});

describe("serve()", () => {
  it("starts the desktop app's server, and rejects a port that is taken", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { serve } = await import("../../src/server/serve.ts");
    const { KeyVault } = await import("../../src/server/keys.ts");
    const dir = mkdtempSync(join(tmpdir(), "minuteca-serve-"));
    const options = (port: number) => ({
      env: { MINUTECA_LOCAL_MODE: "1", MINUTECA_ORIGIN: `http://127.0.0.1:${port}`, MINUTECA_RETENTION_DAYS: "0" },
      port,
      host: "127.0.0.1",
      dbPath: join(dir, "minuteca.sqlite"),
      filesDir: join(dir, "files"),
      distDir: join(dir, "web"),
      vault: KeyVault.fromEnv(Buffer.alloc(32, 7).toString("base64")),
      log: () => {},
    });
    const first = await serve(options(0));
    const port = (first.server.address() as { port: number }).port;
    try {
      await expect(serve(options(port))).rejects.toMatchObject({ code: "EADDRINUSE" });
      await ensureLocalPerson(first.deps.store, TOKEN, Date.now());
      const me = await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { Authorization: `Bearer ${TOKEN}` } });
      // The origin says port 0, so this host is not the server's own: the request is refused.
      expect(me.status).toBe(421);
    } finally {
      await first.close();
    }
    const again = await serve(options(port));
    try {
      await ensureLocalPerson(again.deps.store, TOKEN, Date.now());
      const me = await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { Authorization: `Bearer ${TOKEN}` } });
      expect(me.status).toBe(200);
      expect((await me.json()).localMode).toBe(true);
      expect((await fetch(`http://127.0.0.1:${port}/api/me`)).status).toBe(401);
    } finally {
      await again.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

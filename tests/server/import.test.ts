import { afterEach, describe, expect, it } from "vitest";
import { importedMinutesFrom, speakerNamesFrom } from "../../src/server/app.ts";
import { setup, transcript } from "./helpers.ts";

let t: ReturnType<typeof setup>;
afterEach(() => t?.cleanup());

const json = (body: unknown) => JSON.stringify(body);
const minutes = (n: number, from = Date.parse("2026-11-05T16:00:00Z")) =>
  Array.from({ length: n }, (_, i) => ({ body: `# Minuta ${i + 1}`, provider: i % 2 ? "local" : "anthropic", model: i % 2 ? "qwen3:8b" : "claude-test", edited: i === 0, createdAt: new Date(from + i * 60_000).toISOString(), updatedAt: new Date(from + i * 60_000 + 1000).toISOString() }));

/** A meeting from the desktop app's local mode, sent to the cloud account (docs/design/desktop-local-mode.md, phase 2). */
describe("importing a meeting from the desktop app", () => {
  it("keeps its transcript, voice names and minutes as they were, with nothing paid or run", async () => {
    t = setup();
    const cookie = await t.signIn();
    const id = await t.meetingWithAudio(cookie);
    const r = await t.fetch(`/api/meetings/${id}/import`, {
      method: "PUT",
      cookie,
      body: json({ transcript: transcript("deepgram", 300), speakerNames: { "0": " Ana ", "1": "Luis", "2": "" }, minutes: minutes(2) }),
    });
    expect(r.status).toBe(200);
    const m = await (await t.fetch(`/api/meetings/${id}`, { cookie })).json();
    expect(m).toMatchObject({ status: "done", provider: "deepgram", keySource: null, duration: 300, language: "es", speakerNames: { "0": "Ana", "1": "Luis" }, hasAudio: true, autoPending: [] });
    expect(m.transcript.blocks).toHaveLength(2);
    expect(m.minutesVersions.map((v: { body: string; provider: string; edited: boolean }) => [v.body, v.provider, v.edited])).toEqual([
      ["# Minuta 2", "local", false],
      ["# Minuta 1", "anthropic", true],
    ]);
    expect(m.minutes.createdAt).toBe("2026-11-05T16:01:00.000Z");
    const me = await (await t.fetch("/api/me", { cookie })).json();
    expect(me.usage).toMatchObject({ ownSeconds: 0, hostedSeconds: 0 });

    const again = await t.fetch(`/api/meetings/${id}/import`, { method: "PUT", cookie, body: json({ transcript: transcript() }) });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe("already_uploaded");
  });

  it("keeps only as many versions of the minutes as the person keeps, the newest", async () => {
    t = setup();
    const cookie = await t.signIn();
    await t.fetch("/api/me/llm", { method: "PUT", cookie, body: json({ keep: 5 }) });
    const id = await t.meetingWithAudio(cookie);
    expect((await t.fetch(`/api/meetings/${id}/import`, { method: "PUT", cookie, body: json({ transcript: transcript(), minutes: minutes(12) }) })).status).toBe(200);
    const m = await (await t.fetch(`/api/meetings/${id}`, { cookie })).json();
    expect(m.minutesVersions.map((v: { body: string }) => v.body)).toEqual(["# Minuta 12", "# Minuta 11", "# Minuta 10", "# Minuta 9", "# Minuta 8"]);
  });

  it("works without audio, and with a transcript made on the computer", async () => {
    t = setup();
    const cookie = await t.signIn();
    const id = crypto.randomUUID();
    await t.fetch("/api/meetings", { method: "POST", cookie, body: json({ id, title: "Sin audio", date: "2026-11-05T15:00:00Z", duration: 120 }) });
    const local = { ...transcript(), provider: "local", model: "whisper-base-int8" };
    expect((await t.fetch(`/api/meetings/${id}/import`, { method: "PUT", cookie, body: json({ transcript: local }) })).status).toBe(200);
    expect(await (await t.fetch(`/api/meetings/${id}`, { cookie })).json()).toMatchObject({ status: "done", provider: "local", hasAudio: false, minutes: null });
  });

  it("deletes the uploaded audio when the person asked for that", async () => {
    t = setup();
    const cookie = await t.signIn();
    await t.fetch("/api/me/audio", { method: "PUT", cookie, body: json({ deleteAudio: true }) });
    const id = await t.meetingWithAudio(cookie);
    await t.fetch(`/api/meetings/${id}/import`, { method: "PUT", cookie, body: json({ transcript: transcript() }) });
    expect(await (await t.fetch(`/api/meetings/${id}`, { cookie })).json()).toMatchObject({ status: "done", hasAudio: false });
  });

  it("refuses what minuteca would not have made, and other people's meetings", async () => {
    t = setup();
    const cookie = await t.signIn();
    const id = await t.meetingWithAudio(cookie);
    const put = (b: unknown, c = cookie) => t.fetch(`/api/meetings/${id}/import`, { method: "PUT", cookie: c, body: json(b) });
    const codes = async (b: unknown) => {
      const r = await put(b);
      return [r.status, (await r.json()).error];
    };
    expect(await codes({ transcript: { ...transcript(), provider: "evil" } })).toEqual([400, "invalid_transcript"]);
    expect(await codes({ transcript: { ...transcript(), blocks: [], duration: 0 } })).toEqual([400, "invalid_transcript"]);
    expect(await codes({ transcript: transcript(), speakerNames: { ana: "Ana" } })).toEqual([400, "invalid_speakers"]);
    expect(await codes({ transcript: transcript(), minutes: minutes(31) })).toEqual([400, "invalid_minutes"]);
    expect(await codes({ transcript: transcript(), minutes: [{ ...minutes(1)[0], provider: "nobody" }] })).toEqual([400, "invalid_minutes"]);
    expect(await codes({ transcript: transcript(), minutes: [{ ...minutes(1)[0], body: " " }] })).toEqual([400, "invalid_minutes"]);
    expect((await (await t.fetch(`/api/meetings/${id}`, { cookie })).json()).status).toBe("uploaded");

    await t.fetch("/api/users", { method: "POST", cookie, body: json({ email: "otra@example.org" }) });
    const other = await t.signIn("otra@example.org");
    expect((await put({ transcript: transcript() }, other)).status).toBe(404);
    expect((await t.fetch(`/api/meetings/${id}/import`, { method: "PUT", body: json({ transcript: transcript() }) })).status).toBe(401);
  });
});

describe("import validators", () => {
  it("reads voice names", () => {
    expect(speakerNamesFrom(undefined)).toEqual({});
    expect(speakerNamesFrom({ "0": "Ana", "12": "x".repeat(150) })).toEqual({ "0": "Ana", "12": "x".repeat(100) });
    expect(speakerNamesFrom(["Ana"])).toBeNull();
    expect(speakerNamesFrom({ "100": "Ana" })).toBeNull();
    expect(speakerNamesFrom({ "0": 3 })).toBeNull();
  });

  it("reads minutes versions", () => {
    const now = Date.parse("2026-12-09T00:00:00Z");
    expect(importedMinutesFrom(undefined, now)).toEqual([]);
    expect(importedMinutesFrom(minutes(1), now)).toEqual([
      { body: "# Minuta 1", provider: "anthropic", model: "claude-test", edited: true, createdAt: Date.parse("2026-11-05T16:00:00Z"), updatedAt: Date.parse("2026-11-05T16:00:01Z") },
    ]);
    expect(importedMinutesFrom([{ ...minutes(1)[0], createdAt: "2027-06-01T00:00:00Z" }], now)).toBeNull();
    expect(importedMinutesFrom([{ ...minutes(1)[0], model: "bad model" }], now)).toBeNull();
    expect(importedMinutesFrom("x", now)).toBeNull();
  });
});

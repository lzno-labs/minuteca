import { afterEach, describe, expect, it } from "vitest";
import { fakeTranscriber, setup, transcript } from "./helpers.ts";

let t: ReturnType<typeof setup>;
afterEach(() => t?.cleanup());

const json = (body: unknown) => JSON.stringify(body);

async function person() {
  const cookie = await t.signIn();
  await t.fetch("/api/me/consents", { method: "PUT", cookie, body: json({ provider: "deepgram", granted: true }) });
  await t.fetch("/api/keys/deepgram", { method: "PUT", cookie, body: json({ key: "good-deepgram-key-1234" }) });
  return cookie;
}

describe("deleting the cloud audio once transcribed (ADR 0009)", () => {
  it("is off by default, and keeps the audio", async () => {
    t = setup();
    const cookie = await person();
    expect((await (await t.fetch("/api/me", { cookie })).json()).deleteAudio).toBe(false);
    const id = await t.meetingWithAudio(cookie);
    await t.fetch(`/api/meetings/${id}/transcribe`, { method: "POST", cookie, body: "{}" });
    const m = await (await t.fetch(`/api/meetings/${id}`, { cookie })).json();
    expect(m).toMatchObject({ status: "done", hasAudio: true });
    expect((await t.fetch(`/api/meetings/${id}/audio`, { cookie })).status).toBe(200);
  });

  it("deletes the audio when a provider's transcript is saved, and keeps it when the transcription fails", async () => {
    t = setup();
    const cookie = await person();
    const r = await t.fetch("/api/me/audio", { method: "PUT", cookie, body: json({ deleteAudio: true }) });
    expect(await r.json()).toEqual({ deleteAudio: true });
    expect((await (await t.fetch("/api/me", { cookie })).json()).deleteAudio).toBe(true);

    const id = await t.meetingWithAudio(cookie);
    await t.fetch(`/api/meetings/${id}/transcribe`, { method: "POST", cookie, body: "{}" });
    const m = await (await t.fetch(`/api/meetings/${id}`, { cookie })).json();
    expect(m).toMatchObject({ status: "done", hasAudio: false });
    expect(m.transcript.blocks.length).toBeGreaterThan(0);
    expect((await t.fetch(`/api/meetings/${id}/audio`, { cookie })).status).toBe(404);

    t.cleanup();
    t = setup({ transcribers: { deepgram: fakeTranscriber("deepgram", { result: () => ({ status: "failed", error: "unprocessable" }) }) } });
    const cookie2 = await person();
    await t.fetch("/api/me/audio", { method: "PUT", cookie: cookie2, body: json({ deleteAudio: true }) });
    const failed = await t.meetingWithAudio(cookie2);
    await t.fetch(`/api/meetings/${failed}/transcribe`, { method: "POST", cookie: cookie2, body: "{}" });
    expect(await (await t.fetch(`/api/meetings/${failed}`, { cookie: cookie2 })).json()).toMatchObject({ status: "error", hasAudio: true });
  });

  it("also after a transcript made on the computer from the uploaded audio", async () => {
    t = setup();
    const cookie = await person();
    await t.fetch("/api/me/audio", { method: "PUT", cookie, body: json({ deleteAudio: true }) });
    const id = await t.meetingWithAudio(cookie);
    const local = { ...transcript(), provider: "local", model: "parakeet" };
    expect((await t.fetch(`/api/meetings/${id}/transcript/local`, { method: "PUT", cookie, body: json({ transcript: local }) })).status).toBe(200);
    expect(await (await t.fetch(`/api/meetings/${id}`, { cookie })).json()).toMatchObject({ status: "done", hasAudio: false });
  });

  it("refuses anything but true or false", async () => {
    t = setup();
    const cookie = await person();
    expect((await t.fetch("/api/me/audio", { method: "PUT", cookie, body: json({ deleteAudio: "yes" }) })).status).toBe(400);
  });
});

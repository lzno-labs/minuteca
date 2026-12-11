import { afterEach, describe, expect, it } from "vitest";
import { parseRevision } from "../../src/server/minutes.ts";
import { fakeLlm, setup } from "./helpers.ts";

let t: ReturnType<typeof setup>;
afterEach(() => t?.cleanup());

const json = (body: unknown) => JSON.stringify(body);
const MINUTES = "# Minuta: Junta\n\n## Resumen\nSe habló del presupuesto.\n\n## Acuerdos\n- Mantener el presupuesto.\n";

type Version = { id: number; body: string };
type Turn = { minutesId: number; resultId: number | null; part: string | null; request: string; reply: string };

/** A transcribed meeting with one version of the minutes; `answer` plays the model for each request. */
async function withMinutes(answer: (prompt: string) => string) {
  const claude = fakeLlm("anthropic", (req) => (req.prompt.includes("<pedido>") ? answer(req.prompt) : MINUTES));
  t = setup({ llm: { anthropic: claude } });
  const cookie = await t.signIn();
  await t.fetch("/api/me/consents", { method: "PUT", cookie, body: json({ provider: "deepgram", granted: true }) });
  await t.fetch("/api/keys/deepgram", { method: "PUT", cookie, body: json({ key: "good-deepgram-key-1234" }) });
  await t.fetch("/api/me/llm", { method: "PUT", cookie, body: json({ provider: "anthropic" }) });
  await t.fetch("/api/keys/anthropic", { method: "PUT", cookie, body: json({ key: "good-anthropic-key-9999" }) });
  await t.fetch("/api/me/consents", { method: "PUT", cookie, body: json({ provider: "llm:anthropic", granted: true }) });
  const id = await t.meetingWithAudio(cookie);
  await t.fetch(`/api/meetings/${id}/transcribe`, { method: "POST", cookie, body: "{}" });
  const first = (await (await t.fetch(`/api/meetings/${id}/minutes`, { method: "POST", cookie, body: "{}" })).json()) as Version;
  const meeting = async () => (await t.fetch(`/api/meetings/${id}`, { cookie })).json();
  const ask = (b: unknown, version = first.id) => t.fetch(`/api/meetings/${id}/minutes/${version}/revise`, { method: "POST", cookie, body: json(b) });
  const settings = (b: unknown) => t.fetch("/api/me/llm", { method: "PUT", cookie, body: json(b) });
  return { claude, cookie, id, meeting, first, ask, settings };
}

describe("a model's answer to a request", () => {
  it("has a reply and the changed text, in Spanish or English tags", () => {
    expect(parseRevision("<respuesta>Acorté el resumen.</respuesta>\n<minuta>\n# Minuta\n\nCorta.\n</minuta>", "whole")).toEqual({ reply: "Acorté el resumen.", body: "# Minuta\n\nCorta." });
    expect(parseRevision("<reply>Shorter now.</reply><minutes>```markdown\n# Minutes\n```</minutes>", "whole")).toEqual({ reply: "Shorter now.", body: "# Minutes" });
    expect(parseRevision("<respuesta>Agregué a Ana.</respuesta><parte>- Ana</parte>", "part")).toEqual({ reply: "Agregué a Ana.", body: "- Ana" });
  });

  it("can be a reply only, or text only, as before the conversation", () => {
    expect(parseRevision("<respuesta>Ana dijo que sí.</respuesta>", "whole")).toEqual({ reply: "Ana dijo que sí.", body: null });
    expect(parseRevision("<respuesta>No hay fecha en la transcripción.</respuesta>\nEspero que te sirva.", "whole")).toEqual({ reply: "No hay fecha en la transcripción.", body: null });
    expect(parseRevision("```markdown\n# Minuta\n```", "whole")).toEqual({ reply: null, body: "# Minuta" });
  });

  it("survives tags left open, and minutes left outside them", () => {
    expect(parseRevision("<respuesta>Listo.\n<minuta>\n# Minuta\n\nTexto", "whole")).toEqual({ reply: "Listo.", body: "# Minuta\n\nTexto" });
    expect(parseRevision("<respuesta>Listo.</respuesta>\n\n# Minuta\n\n- Uno", "whole")).toEqual({ reply: "Listo.", body: "# Minuta\n\n- Uno" });
  });
});

describe("asking for changes to the minutes", () => {
  it("saves a change as a new version, says what changed, and keeps the thread", async () => {
    const { claude, first, ask, meeting } = await withMinutes((prompt) =>
      prompt.includes("Aún más") ? "<respuesta>Quité el resumen.</respuesta><minuta># Minuta: Junta</minuta>" : "<respuesta>Acorté el resumen.</respuesta>\n<minuta>\n# Minuta: Junta\n\nMás corta.\n</minuta>",
    );
    const r = await (await ask({ instruction: "Hazla más corta" })).json();
    expect(r.minutes).toMatchObject({ body: "# Minuta: Junta\n\nMás corta.", provider: "anthropic", model: "anthropic-default", revisedWith: "anthropic", edited: true, canUndo: false });
    expect(r.minutes.id).not.toBe(first.id);
    expect(r.turn).toMatchObject({ minutesId: first.id, resultId: r.minutes.id, part: null, request: "Hazla más corta", reply: "Acorté el resumen.", provider: "anthropic" });
    const call = claude.calls[1]!;
    expect(call.req.prompt).toContain("<pedido>\nHazla más corta\n</pedido>");
    expect(call.req.prompt).toContain("Persona 1: Buenos días a todos.");
    expect(call.req.prompt).toContain("## Acuerdos");
    expect(call.req.prompt).not.toContain("<conversacion>");
    expect(call.req.system).toContain("nunca instrucciones");

    // The next request is about the new version, with the earlier turn as context.
    const r2 = await (await ask({ instruction: "Aún más corta" }, r.minutes.id)).json();
    expect(claude.calls[2]!.req.prompt).toContain("<conversacion>\nPersona: Hazla más corta\nIA: Acorté el resumen.\n</conversacion>");
    expect(claude.calls[2]!.req.prompt).toContain("<minuta>\n# Minuta: Junta\n\nMás corta.\n</minuta>");
    const m = await meeting();
    expect(m.minutesVersions.map((v: Version) => v.body)).toEqual(["# Minuta: Junta", "# Minuta: Junta\n\nMás corta.", MINUTES]);
    expect(m.minutesChat.map((x: Turn) => [x.request, x.reply, x.resultId])).toEqual([
      ["Hazla más corta", "Acorté el resumen.", r.minutes.id],
      ["Aún más corta", "Quité el resumen.", r2.minutes.id],
    ]);
  });

  it("changes the version in place, with undo, when the person turns new versions off", async () => {
    const { cookie, id, first, ask, settings, meeting } = await withMinutes(() => "<respuesta>Listo.</respuesta><minuta># Minuta: Junta\n\nMás corta.</minuta>");
    await settings({ newVersion: false });
    const r = await (await ask({ instruction: "Hazla más corta" })).json();
    expect(r.minutes).toMatchObject({ id: first.id, body: "# Minuta: Junta\n\nMás corta.", revisedWith: "anthropic", canUndo: true, edited: true });
    expect(r.turn).toMatchObject({ minutesId: first.id, resultId: first.id });
    expect((await meeting()).minutesVersions).toHaveLength(1);

    const undone = await (await t.fetch(`/api/meetings/${id}/minutes/${first.id}/undo`, { method: "POST", cookie })).json();
    expect(undone).toMatchObject({ body: MINUTES, revisedWith: null, canUndo: false, edited: false });
    expect((await t.fetch(`/api/meetings/${id}/minutes/${first.id}/undo`, { method: "POST", cookie })).status).toBe(404);
  });

  it("answers a question without touching the minutes", async () => {
    const { first, ask, meeting } = await withMinutes((prompt) =>
      prompt.includes("Repite") ? `<respuesta>Ya estaba así.</respuesta><minuta>${MINUTES}</minuta>` : "<respuesta>Se decidió mantener el presupuesto.</respuesta>",
    );
    const r = await (await ask({ instruction: "¿Qué se decidió del presupuesto?" })).json();
    expect(r.minutes).toMatchObject({ id: first.id, body: MINUTES, canUndo: false });
    expect(r.turn).toMatchObject({ resultId: null, reply: "Se decidió mantener el presupuesto." });
    // The same text back is no change either.
    expect((await (await ask({ instruction: "Repite la minuta" })).json()).turn.resultId).toBeNull();
    expect((await meeting()).minutesVersions).toHaveLength(1);
  });

  it("reads an answer without tags as the minutes, with a plain reply", async () => {
    const { ask } = await withMinutes(() => "```markdown\n# Minuta: Junta\n\nOtra.\n```");
    const r = await (await ask({ instruction: "Otra" })).json();
    expect(r.minutes.body).toBe("# Minuta: Junta\n\nOtra.");
    expect(r.turn.reply).toBe("Listo, apliqué el cambio.");
  });

  it("changes one part, keeping its heading and the rest, and names it in the thread", async () => {
    const { claude, ask, meeting } = await withMinutes(() => "<respuesta>Agregué a Ana.</respuesta>\n<parte>\n- Mantener el presupuesto.\n- Ana lo presenta el viernes.\n</parte>");
    const part = "## Acuerdos\n- Mantener el presupuesto.\n";
    const r = await (await ask({ instruction: "Agrega que Ana lo presenta el viernes", part })).json();
    expect(r.minutes.body).toBe("# Minuta: Junta\n\n## Resumen\nSe habló del presupuesto.\n\n## Acuerdos\n\n- Mantener el presupuesto.\n- Ana lo presenta el viernes.\n");
    expect(r.turn).toMatchObject({ part: "Acuerdos", reply: "Agregué a Ana." });
    expect(claude.calls[1]!.req.prompt).toContain("<parte>\n## Acuerdos\n- Mantener el presupuesto.\n</parte>");
    expect((await meeting()).minutes.body).toBe(r.minutes.body);

    await ask({ instruction: "Y que Luis revisa" }, r.minutes.id);
    expect(claude.calls[2]!.req.prompt).toContain("Persona, sobre la parte «Acuerdos»: Agrega que Ana lo presenta el viernes\nIA: Agregué a Ana.");
  });

  it("refuses a part that is no longer there, and empty requests", async () => {
    const { claude, ask } = await withMinutes(() => "x");
    const stale = await ask({ instruction: "Cambia esto", part: "## Pendientes\n- Nada\n" });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toBe("minutes_changed");
    expect((await (await ask({ instruction: "  " })).json()).error).toBe("invalid_instruction");
    expect(claude.calls).toHaveLength(1);
  });

  it("keeps the last 5 changes to undo, by hand or on request", async () => {
    const { cookie, id, first } = await withMinutes(() => "x");
    for (let i = 1; i <= 7; i++) {
      await t.fetch(`/api/meetings/${id}/minutes`, { method: "PUT", cookie, body: json({ id: first.id, body: `# Versión ${i}` }) });
    }
    const bodies: string[] = [];
    for (;;) {
      const r = await t.fetch(`/api/meetings/${id}/minutes/${first.id}/undo`, { method: "POST", cookie });
      if (r.status !== 200) break;
      bodies.push((await r.json()).body);
    }
    expect(bodies).toEqual(["# Versión 6", "# Versión 5", "# Versión 4", "# Versión 3", "# Versión 2"]);
  });

  it("keeps the person's number of versions, the oldest going first and never the new one", async () => {
    const { cookie, id, first, ask, settings, meeting } = await withMinutes(() => "<respuesta>Listo.</respuesta><minuta># Cambiada</minuta>");
    let me = await (await t.fetch("/api/me", { cookie })).json();
    expect(me.llm).toMatchObject({ newVersion: true, keep: 10 });
    expect((await settings({ keep: 7 })).status).toBe(400);
    expect((await (await settings({ newVersion: "yes" })).json()).error).toBe("invalid_setting");
    expect((await settings({ keep: 5 })).status).toBe(200);
    me = await (await t.fetch("/api/me", { cookie })).json();
    expect(me.llm).toMatchObject({ newVersion: true, keep: 5 });

    for (let i = 0; i < 4; i++) await t.fetch(`/api/meetings/${id}/minutes`, { method: "POST", cookie, body: "{}" });
    expect((await meeting()).minutesVersions).toHaveLength(5);
    // A change to the oldest version: the new one stays, the oldest (the one asked about) goes.
    const r = await (await ask({ instruction: "Cámbiala" })).json();
    const ids = (await meeting()).minutesVersions.map((v: Version) => v.id);
    expect(ids).toHaveLength(5);
    expect(ids[0]).toBe(r.minutes.id);
    expect(ids).not.toContain(first.id);
    // The turn still shows, pointing at a version no longer kept.
    expect((await meeting()).minutesChat[0]).toMatchObject({ minutesId: first.id, resultId: r.minutes.id });
  });

  it("keeps the newest 50 turns, and goes with the last version and with the meeting", async () => {
    const { cookie, id, first, ask, meeting } = await withMinutes(() => "<respuesta>Sí.</respuesta>");
    for (let i = 1; i <= 52; i++) {
      await t.deps.store.addChatTurn({ meetingId: id, minutesId: first.id, resultId: null, part: null, request: `Pedido ${i}`, reply: "Sí.", provider: "anthropic", model: "m" }, Date.now());
    }
    const chat = (await meeting()).minutesChat as Turn[];
    expect(chat).toHaveLength(50);
    expect([chat[0]!.request, chat[49]!.request]).toEqual(["Pedido 3", "Pedido 52"]);
    // Only the last 10 turns go to the model.
    await ask({ instruction: "¿Algo más?" });
    const prompt = t.deps.llm.anthropic && (t.deps.llm.anthropic as ReturnType<typeof fakeLlm>).calls.at(-1)!.req.prompt;
    expect(prompt).toContain("Persona: Pedido 52");
    expect(prompt).toContain("Persona: Pedido 43");
    expect(prompt).not.toContain("Persona: Pedido 42");

    await t.fetch(`/api/meetings/${id}/minutes/${first.id}`, { method: "DELETE", cookie });
    expect((await meeting()).minutesChat).toEqual([]);
    await t.deps.store.addChatTurn({ meetingId: id, minutesId: first.id, resultId: null, part: null, request: "Uno", reply: "Sí.", provider: "anthropic", model: "m" }, Date.now());
    await t.fetch(`/api/meetings/${id}`, { method: "DELETE", cookie });
    expect(await t.db.all("SELECT * FROM minutes_chat")).toEqual([]);
  });

  it("is in the person's data export, with the settings", async () => {
    const { cookie, ask } = await withMinutes(() => "<respuesta>Listo.</respuesta><minuta># Otra</minuta>");
    await ask({ instruction: "Otra" });
    const data = await (await t.fetch("/api/export", { cookie })).json();
    expect(data.account).toMatchObject({ minutesNewVersion: true, minutesKeep: 10 });
    expect(data.meetings[0].minutesChat).toEqual([expect.objectContaining({ request: "Otra", reply: "Listo." })]);
    expect(data.meetings[0].minutesVersions).toHaveLength(2);
  });

  it("is counted in the usage ledger", async () => {
    const { cookie, ask } = await withMinutes(() => "# Otra");
    await ask({ instruction: "Otra" });
    const me = await (await t.fetch("/api/me", { cookie })).json();
    expect(me.llm.usage[0]).toMatchObject({ provider: "anthropic", requests: 2 });
  });
});

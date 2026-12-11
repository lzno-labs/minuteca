import { describe, expect, it } from "vitest";
import { t } from "../../src/web/i18n";
import { turnAction, versionKind, versionLabel } from "../../src/web/lib/versions";

const es = (key, vars) => t(key, vars, "es");
const when = (iso) => iso.slice(11, 16);
const at = (hhmm) => `2026-12-11T${hhmm}:00.000Z`;

// Newest first, as the server sends them.
const versions = [
  { id: 9, provider: "anthropic", edited: true, revisedWith: "gemini", canUndo: false, createdAt: at("10:42"), updatedAt: at("10:42") },
  { id: 7, provider: "gemini", edited: true, revisedWith: null, canUndo: true, createdAt: at("10:00"), updatedAt: at("10:30") },
  { id: 4, provider: "anthropic", edited: false, revisedWith: null, canUndo: false, createdAt: at("09:00"), updatedAt: at("09:00") },
];

describe("versions of the minutes", () => {
  it("say how each one came to be", () => {
    expect(versions.map(versionKind)).toEqual(["revised", "edited", "made"]);
  });

  it("are labelled with their number, oldest first, for the compact selector", () => {
    expect(versionLabel(versions, 0, es, when)).toBe("Versión 3 de 3 · ajustada a tu pedido, 10:42");
    expect(versionLabel(versions, 1, es, when)).toBe("Versión 2 de 3 · editada por ti, 10:30");
    expect(versionLabel(versions, 2, es, when)).toBe("Versión 1 de 3 · Claude (Anthropic), 09:00");
    expect(versionLabel(versions, 0, (k, v) => t(k, v, "en"), when)).toBe("Version 3 of 3 · adjusted on your request, 10:42");
  });
});

describe("a turn of the conversation", () => {
  const turn = (over) => ({ id: 1, minutesId: 4, resultId: 9, createdAt: at("10:42"), ...over });

  it("offers the version it made, unless it is on screen or gone", () => {
    expect(turnAction(turn(), versions, 4, true)).toBe("view");
    expect(turnAction(turn(), versions, 9, true)).toBe("shown");
    expect(turnAction(turn({ resultId: 2 }), versions, 9, true)).toBe("gone");
    expect(turnAction(turn({ resultId: null }), versions, 9, true)).toBeNull();
  });

  it("offers undo only for the last change made in place, while nothing changed it since", () => {
    const inPlace = turn({ minutesId: 7, resultId: 7, createdAt: at("10:30") });
    expect(turnAction(inPlace, versions, 7, true)).toBe("undo");
    expect(turnAction(inPlace, versions, 7, false)).toBe("shown");
    expect(turnAction({ ...inPlace, createdAt: at("10:20") }, versions, 4, true)).toBe("view");
  });
});

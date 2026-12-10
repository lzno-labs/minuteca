import { afterEach, describe, expect, it, vi } from "vitest";
import { bridgeErrorCode, chosenLocalModel, desktopBridge, detectOs, hasLocalModels, hasModes, hasUpload, hostOf, installerFile, installerUrl, progressFraction, progressText, timeLeft, timeLeftText, uploadNotes } from "../../src/web/lib/desktop";

describe("desktop bridge", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is there only inside the desktop app", () => {
    vi.stubGlobal("window", {});
    expect(desktopBridge()).toBeNull();
    const bridge = { transcribe: () => {} };
    vi.stubGlobal("window", { minutecaDesktop: bridge });
    expect(desktopBridge()).toBe(bridge);
  });

  it("knows which desktop apps choose local models, and which model to use", () => {
    expect(hasLocalModels({ transcribe() {} })).toBe(false);
    expect(hasLocalModels({ transcribe() {}, models() {} })).toBe(true);
    const models = [{ id: "parakeet-v3", recommended: true }, { id: "whisper-small" }];
    expect(chosenLocalModel(models, "whisper-small")).toBe("whisper-small");
    expect(chosenLocalModel(models, "whisper-gone")).toBe("parakeet-v3");
    expect(chosenLocalModel(models, undefined)).toBe("parakeet-v3");
    expect(chosenLocalModel([], "x")).toBeNull();
  });

  it("turns progress into texts", () => {
    expect(progressText(null)).toEqual({ key: "local.starting", values: {} });
    expect(progressText({ step: "models", done: 120e6, total: 710e6 })).toEqual({ key: "local.models", values: { done: 120, total: 710 } });
    expect(progressText({ step: "text", done: 3, total: 18 })).toEqual({ key: "local.text", values: { percent: 16 } });
    expect(progressText({ step: "text", done: 17.99, total: 18 }).values.percent).toBe(99);
    expect(progressText({ step: "voices" }).key).toBe("local.voices");
    expect(progressText({ step: "voices", done: 27, total: 108 })).toEqual({ key: "local.voicesProgress", values: { percent: 25 } });
    expect(progressFraction({ step: "voices" })).toBeNull();
    expect(progressFraction({ step: "text", done: 30, total: 20 })).toBe(1);
    expect(progressText({ step: "whatever" }).key).toBe("local.starting");
  });

  it("says how long is left from the computer's own speed", () => {
    // Too soon: under 5 seconds or 2 % of the step.
    expect(timeLeft({ at: 0, fraction: 0.1 }, { at: 4000, fraction: 0.3 })).toBeNull();
    expect(timeLeft({ at: 0, fraction: 0.1 }, { at: 60_000, fraction: 0.11 })).toBeNull();
    // From 10 % to 30 % in a minute: the other 70 % takes three and a half minutes.
    expect(timeLeft({ at: 0, fraction: 0.1 }, { at: 60_000, fraction: 0.3 })).toBe(210_000);
    expect(timeLeftText("voices", 210_000)).toEqual({ key: "local.leftStep", values: { minutes: 4 } });
    expect(timeLeftText("text", 210_000)).toEqual({ key: "local.left", values: { minutes: 4 } });
    expect(timeLeftText("text", 59_000).key).toBe("local.leftLess");
    expect(timeLeftText("models", 30_000).key).toBe("local.leftLessStep");
    expect(timeLeftText("voices", null).key).toBe("local.estimating");
  });

  it("names the installers of the newest release for the download page", () => {
    expect(detectOs("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(detectOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("mac");
    expect(detectOs("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBeNull();
    expect(installerFile("windows")).toBe("minuteca-windows-x64.exe");
    expect(installerFile("mac")).toBe("minuteca-mac-arm64.dmg");
    expect(installerFile("mac-intel")).toBe("minuteca-mac-x64.dmg");
    expect(installerUrl("mac")).toBe("https://github.com/lzno-labs/minuteca/releases/latest/download/minuteca-mac-arm64.dmg");
  });
});

describe("bridgeErrorCode", () => {
  it("reads the code from the message, as Electron copies errors across the bridge", () => {
    expect(bridgeErrorCode(Object.assign(new Error("x"), { code: "cancelled" }))).toBe("cancelled");
    expect(bridgeErrorCode(new Error("cancelled"))).toBe("cancelled");
    expect(bridgeErrorCode(new Error("invalid_setting"))).toBe("invalid_setting");
    expect(bridgeErrorCode(new Error("Error invoking remote method 'desktop:x': boom"))).toBe("generic");
    expect(bridgeErrorCode(null, "engine_failed")).toBe("engine_failed");
  });

  it("knows desktop apps that run on the computer without an account", () => {
    expect(hasModes(null)).toBe(false);
    expect(hasModes({ models: () => {} })).toBe(false);
    expect(hasModes({ mode: () => {}, setMode: () => {} })).toBe(true);
    expect(hostOf("https://minuteca.lzno.app")).toBe("minuteca.lzno.app");
    expect(hostOf("http://127.0.0.1:8787")).toBe("127.0.0.1:8787");
  });
});

describe("uploading a local meeting", () => {
  it("knows desktop apps that can send meetings to the account", () => {
    expect(hasUpload({ mode: () => {} })).toBe(false);
    expect(hasUpload({ uploadMeeting: () => {}, cloudAccount: () => {} })).toBe(true);
  });

  it("says where the meeting went and why its audio stayed here", () => {
    const cloud = "https://minuteca.lzno.app";
    expect(uploadNotes({ texts: true, audio: "send", cloud })).toEqual([{ key: "desktopMode.uploaded", values: { host: "minuteca.lzno.app" } }]);
    expect(uploadNotes({ texts: true, audio: "too_large", cloud }).map((n) => n.key)).toEqual(["desktopMode.uploaded", "desktopMode.noAudioTooLarge"]);
    expect(uploadNotes({ texts: true, audio: "deleted", cloud }).map((n) => n.key)).toEqual(["desktopMode.uploaded", "desktopMode.noAudioDeleted"]);
    expect(uploadNotes({ texts: false, audio: "send", cloud }).map((n) => n.key)).toEqual(["desktopMode.uploadedAudioOnly"]);
  });
});

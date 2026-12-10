/**
 * The desktop app (desktop/, docs/adr/0005) shows this same web app and adds a small bridge,
 * window.minutecaDesktop. The web adapts only where the bridge is present: sign-in through the
 * app and transcription on the computer. In a browser nothing here changes.
 */
export function desktopBridge() {
  return (typeof window !== "undefined" && window.minutecaDesktop) || null;
}

/** Desktop app 0.1.2 and later list, download and delete local speech models (docs/adr/0007). */
export const hasLocalModels = (bridge) => Boolean(bridge && typeof bridge.models === "function");

/** The model to transcribe with: the one chosen on this computer if it still exists, else the recommended one. */
export function chosenLocalModel(models, saved) {
  if (!Array.isArray(models) || !models.length) return null;
  return (models.find((m) => m.id === saved) ?? models.find((m) => m.recommended) ?? models[0]).id;
}

/** Progress from the bridge to a translation key and its values. */
export function progressText(p) {
  if (!p) return { key: "local.starting", values: {} };
  const mb = (n) => Math.round((n || 0) / 1e6);
  const fraction = progressFraction(p);
  // Floor, so it never says 100 % before the step ends.
  const percent = Math.floor(100 * (fraction ?? 0));
  switch (p.step) {
    case "models":
      return { key: "local.models", values: { done: mb(p.done), total: mb(p.total) } };
    case "voices":
      // Before the engine reports parts (app 0.1.5 and older never does), only the step.
      return fraction === null ? { key: "local.voices", values: {} } : { key: "local.voicesProgress", values: { percent } };
    case "text":
      return { key: "local.text", values: { percent } };
    case "audio":
    case "decode":
    case "save":
      return { key: `local.${p.step}`, values: {} };
    default:
      return { key: "local.starting", values: {} };
  }
}

/** How far a step of the local transcription is, from 0 to 1, or null if the app does not say. */
export function progressFraction(p) {
  return p?.total > 0 ? Math.min(1, Math.max(0, (p.done ?? 0) / p.total)) : null;
}

/**
 * Milliseconds left in a step, from the speed between its first report and the latest one (the
 * computer's real speed), or null until there is enough to tell (5 seconds and 2 % of the step).
 * Each point is { at: milliseconds, fraction: 0 to 1 }.
 */
export function timeLeft(first, last) {
  if (!first || !last) return null;
  const done = last.fraction - first.fraction;
  const took = last.at - first.at;
  if (done < 0.02 || took < 5000) return null;
  return Math.max(0, (took / done) * (1 - last.fraction));
}

/** What to say about the time left. The text step is the last one; the others say "this step". */
export function timeLeftText(step, ms) {
  if (ms === null || ms === undefined) return { key: "local.estimating", values: {} };
  const last = step === "text";
  if (ms < 60_000) return { key: last ? "local.leftLess" : "local.leftLessStep", values: {} };
  return { key: last ? "local.left" : "local.leftStep", values: { minutes: Math.ceil(ms / 60_000) } };
}

/** Where the desktop app is published: GitHub Releases of the open core (docs/adr/0005). */
export const RELEASES = "https://github.com/lzno-labs/minuteca/releases";

/** Which installer to offer first, from the browser's own description. */
export function detectOs(userAgent = "") {
  if (/Windows/i.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/i.test(userAgent) && !/iPhone|iPad/i.test(userAgent)) return "mac";
  return null;
}

/** Installer names, as desktop/electron-builder.yml writes them: the same in every release. */
export const installerFile = (kind) => (kind === "windows" ? "minuteca-windows-x64.exe" : `minuteca-mac-${kind === "mac-intel" ? "x64" : "arm64"}.dmg`);

/** GitHub sends the newest release's file for this link. */
export const installerUrl = (kind) => `${RELEASES}/latest/download/${installerFile(kind)}`;

/** Desktop app 0.1.4 and later run minuteca on the computer without an account (docs/adr/0009). */
export const hasModes = (bridge) => Boolean(bridge && typeof bridge.mode === "function" && typeof bridge.setMode === "function");

/** The cloud server's name for the page, from its address. */
export function hostOf(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return "minuteca.lzno.app";
  }
}

/**
 * The error code of a failed bridge call. Electron copies errors across the bridge with their
 * message only (custom properties are lost), and the app puts the code in the message.
 */
export function bridgeErrorCode(err, fallback = "generic") {
  if (typeof err?.code === "string" && err.code) return err.code;
  const m = typeof err?.message === "string" ? err.message : "";
  return /^[a-z][a-z_]{1,39}$/.test(m) ? m : fallback;
}

/** Desktop app 0.1.4 and later send chosen local meetings to the cloud account (phase 2 of docs/adr/0009). */
export const hasUpload = (bridge) => Boolean(bridge && typeof bridge.uploadMeeting === "function" && typeof bridge.cloudAccount === "function");

/** The message after a meeting went to the account: where to open it, and why its audio stayed here, if it did. */
export function uploadNotes(result) {
  const host = hostOf(result?.cloud);
  const notes = [result?.texts ? { key: "desktopMode.uploaded", values: { host } } : { key: "desktopMode.uploadedAudioOnly", values: { host } }];
  if (result?.audio === "too_large") notes.push({ key: "desktopMode.noAudioTooLarge", values: {} });
  if (result?.audio === "deleted") notes.push({ key: "desktopMode.noAudioDeleted", values: {} });
  return notes;
}

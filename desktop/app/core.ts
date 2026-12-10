// Pure helpers for the desktop app (docs/design/desktop-app.md). No Electron imports, so they are
// tested in Node with the rest of the repo.
import { createHash, randomBytes } from "node:crypto";

export const DEFAULT_SERVER = "https://minuteca.lzno.app";

/** The server the app shows: https, or http only on this computer (development and self-hosting). */
export function serverOrigin(input: unknown): string | null {
  if (typeof input !== "string" || !input.trim()) return null;
  try {
    const u = new URL(input.trim());
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
    if (u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

const base64Url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The app's secret for one sign-in (ADR 0003): only its hash goes with the link request. */
export function newVerifier(): string {
  return base64Url(randomBytes(32));
}

export function challengeOf(verifier: string): string {
  return base64Url(createHash("sha256").update(verifier).digest());
}

/** The sign-in token from minuteca://acceso?t=…, or null for anything else. */
export function accessToken(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "minuteca:" || (u.hostname || u.pathname.replace(/^\/+/, "")) !== "acceso") return null;
    const t = u.searchParams.get("t") ?? "";
    return /^[0-9a-f]{64}$/.test(t) ? t : null;
  } catch {
    return null;
  }
}

/** The first minuteca:// link among a process's arguments (Windows opens links in a new process). */
export function linkInArgs(argv: readonly string[]): string | null {
  return argv.find((a) => a.startsWith("minuteca://")) ?? null;
}

/** Meeting ids are UUIDs made by the web; anything else never reaches a URL. */
export const isMeetingId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(id);

/** Where the window may go: only its own server. Everything else opens in the browser. */
export function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/** Links the browser may open for the person: web pages and mail only. */
export function externalAllowed(url: string): boolean {
  try {
    return ["https:", "http:", "mailto:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** Decoded audio travels between processes as 16-bit PCM: half the size of floats. */
export function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    out[i] = s < 0 ? s * 32768 : s * 32767;
  }
  return out;
}

export function toFloat32(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i]! / 32768;
  return out;
}

/** Errors the web shows (errors.<code> in locales); anything unknown becomes "generic". */
export const LOCAL_ERRORS = new Set([
  "cancelled",
  "signed_out",
  "network",
  "decode_failed",
  "models_failed",
  "engine_failed",
  "not_ready",
  "not_found",
  "invalid_transcript",
  "too_many",
  "mail_failed",
  "invalid_email",
  "code_invalid",
  "not_allowed",
  "already_uploaded",
  "too_large",
  "invalid_minutes",
  "invalid_speakers",
]);
export const errorCode = (code: unknown): string => (typeof code === "string" && LOCAL_ERRORS.has(code) ? code : "generic");

/* ---------- updates on Mac without a Developer ID (docs/adr/0008) ---------- */

/** Release files are downloaded from here, by the fixed names electron-builder.yml gives them. */
export const RELEASE_DOWNLOADS = "https://github.com/lzno-labs/minuteca/releases/download";

export interface FeedFile {
  url: string;
  sha512: string;
  size?: number;
}

/** The update archive for this Mac (Apple or Intel chip) in latest-mac.yml, or null. */
export function macArchive(files: readonly FeedFile[] | undefined, arch: string): FeedFile | null {
  const name = `minuteca-mac-${arch === "arm64" ? "arm64" : "x64"}.zip`;
  return files?.find((f) => f.url === name && typeof f.sha512 === "string") ?? null;
}

/** Where to download a release file, only for plain version numbers and the archive names above. */
export function releaseFileUrl(version: string, file: string): string | null {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^minuteca-mac-(arm64|x64)\.zip$/.test(file)) return null;
  return `${RELEASE_DOWNLOADS}/v${version}/${file}`;
}

/** The .app bundle around this executable (…/minuteca.app/Contents/MacOS/minuteca), or null. */
export function bundleOf(execPath: string): string | null {
  return /^(\/.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)?.[1] ?? null;
}

/**
 * Whether the app may replace itself there: not while it runs from the disk image, nor from the
 * read-only copy macOS makes of an app that was never moved out of Downloads (App Translocation).
 */
export function replaceable(bundle: string): boolean {
  return !bundle.startsWith("/Volumes/") && !bundle.includes("/AppTranslocation/");
}

/**
 * Runs after the app quits (detached): swaps the checked new bundle in, keeps the old one if the
 * swap fails, and opens the app again when asked. Takes PID, APP, NEXT, WORK and REOPEN from the
 * environment, so no path is ever pasted into the script.
 */
export const SWAP_SCRIPT = `
while kill -0 "$PID" 2>/dev/null; do sleep 0.2; done
OLD="$WORK/previous.app"
if mv "$APP" "$OLD"; then
  if mv "$NEXT" "$APP"; then rm -rf "$WORK"; else mv "$OLD" "$APP"; fi
fi
xattr -dr com.apple.quarantine "$APP" 2>/dev/null
if [ "$REOPEN" = "1" ]; then open "$APP"; fi
`;

/* ---------- local mode: minuteca on this computer, without an account (docs/adr/0009) ---------- */

export type Mode = "local" | "cloud";

/** The saved mode; without one, the cloud for an app already signed in there, else local. */
export function pickMode(saved: unknown, hasCloudSession: boolean): Mode {
  if (saved === "local" || saved === "cloud") return saved;
  return hasCloudSession ? "cloud" : "local";
}

/** Ports the local server may use, always the same few so the page's storage stays put. */
export const LOCAL_PORTS: readonly number[] = Array.from({ length: 21 }, (_, i) => 47615 + i);

/** The last port first, then the rest of the range. */
export function portsToTry(saved: unknown): number[] {
  const last = Number(saved);
  return LOCAL_PORTS.includes(last) ? [last, ...LOCAL_PORTS.filter((p) => p !== last)] : [...LOCAL_PORTS];
}

export interface LocalOptions {
  /** A local language model that speaks the OpenAI API (Ollama, LM Studio); empty for none. */
  llmUrl: string;
  llmModel: string;
  /** 0 keeps meetings until deleted; 30 deletes them after 30 days, as in the cloud. */
  deleteAfterDays: 0 | 30;
}

export const DEFAULT_LOCAL_OPTIONS: LocalOptions = { llmUrl: "", llmModel: "", deleteAfterDays: 0 };

/** Options from the page or the config file, checked; null when something is off. */
export function localOptions(input: unknown): LocalOptions | null {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const llmUrl = typeof o.llmUrl === "string" ? o.llmUrl.trim() : "";
  const llmModel = typeof o.llmModel === "string" ? o.llmModel.trim() : "";
  const days = o.deleteAfterDays === 30 ? 30 : o.deleteAfterDays === 0 || o.deleteAfterDays === undefined ? 0 : null;
  if (days === null) return null;
  if (llmUrl) {
    try {
      const u = new URL(llmUrl);
      if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) return null;
    } catch {
      return null;
    }
  }
  if (llmModel && !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(llmModel)) return null;
  return { llmUrl, llmModel, deleteAfterDays: days };
}

/** The settings the core's server reads, for the local mode on this port. */
export function localEnv(port: number, o: LocalOptions, timeZone: string, version: string): Record<string, string> {
  return {
    MINUTECA_LOCAL_MODE: "1",
    MINUTECA_ORIGIN: `http://127.0.0.1:${port}`,
    MINUTECA_RETENTION_DAYS: String(o.deleteAfterDays),
    // Providers cannot reach this computer: the app sends them the audio and asks for the result.
    MINUTECA_PROVIDER_AUDIO: "upload",
    MINUTECA_CONVERT: "server",
    MINUTECA_MAX_AUDIO_MB: "2048",
    MAIL_PROVIDER: "console",
    MINUTECA_TZ: timeZone || "America/Costa_Rica",
    LZNO_CORE_SHA: `desktop-${version}`,
    ...(o.llmUrl ? { MINUTECA_LLM_LOCAL_URL: o.llmUrl, MINUTECA_LLM_LOCAL_MODEL: o.llmModel || "llama3.1" } : {}),
  };
}

/* ---------- phase 2: a local meeting sent to the cloud account (docs/design/desktop-local-mode.md) ---------- */

/** What the local server answers for a meeting (GET /api/meetings/:id), as far as uploading it goes. */
export interface LocalMeeting {
  id: string;
  title: string;
  date: string;
  source: string;
  status: string;
  duration: number;
  hasAudio: boolean;
  audioType: string | null;
  audioBytes: number | null;
  speakerNames: Record<string, string>;
  transcript: unknown;
  minutesVersions?: { body: string; provider: string; model: string; edited: boolean; createdAt: string; updatedAt: string }[];
}

export interface CloudAccount {
  email: string;
  maxAudioBytes: number;
  deleteAudio: boolean;
  retentionDays: number;
}

/** How the audio goes: sent, already there, left out (too large for the cloud, or the person deletes it there), or none. */
export type AudioPlan = "send" | "there" | "too_large" | "deleted" | "none";

/**
 * What to send for one meeting: its audio and, once transcribed, its texts. A string is an error code:
 * a meeting with neither cannot go, nor one still being transcribed.
 */
export function uploadPlan(m: LocalMeeting, account: CloudAccount, cloud: { status: string; hasAudio: boolean }): { audio: AudioPlan; texts: boolean } | string {
  if (cloud.status === "done") return "already_uploaded";
  if (m.status === "transcribing" || m.status === "converting") return "not_ready";
  const texts = m.status === "done" && Boolean(m.transcript);
  if (!texts && !m.hasAudio) return "not_ready";
  let audio: AudioPlan = "none";
  if (cloud.hasAudio) audio = "there";
  else if (m.hasAudio && texts && account.deleteAudio) audio = "deleted";
  else if (m.hasAudio && (m.audioBytes ?? 0) > account.maxAudioBytes) audio = "too_large";
  else if (m.hasAudio) audio = "send";
  // Without its texts the meeting is only its audio: if that cannot go, nothing can.
  if (!texts && audio === "too_large") return "too_large";
  return { audio, texts };
}

/** The body of PUT /api/meetings/:id/import in the cloud. */
export function importBody(m: LocalMeeting) {
  return {
    transcript: m.transcript,
    speakerNames: m.speakerNames ?? {},
    minutes: (m.minutesVersions ?? []).map((v) => ({ body: v.body, provider: v.provider, model: v.model, edited: v.edited, createdAt: v.createdAt, updatedAt: v.updatedAt })),
  };
}

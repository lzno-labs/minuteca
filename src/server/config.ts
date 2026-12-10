// Settings from environment variables (see .env.example). Nothing secret has a default.
import { consoleMail, resendMail, type Mail } from "./mail/mail.ts";

export type EnvVars = Record<string, string | undefined>;

export interface Config {
  /** Public address, without a trailing slash. Cookie-authenticated writes are accepted only from it. */
  origin: string;
  coreSha: string;
  /** Days meetings are kept; 0 keeps them until the person deletes them (desktop local mode). */
  retentionDays: number;
  /**
   * The desktop app's own server (docs/adr/0009-desktop-local-mode.md): one person on one computer,
   * no email sign-in, and only requests addressed to the origin's host are answered.
   */
  localMode: boolean;
  /** Largest audio upload, in bytes. */
  maxAudioBytes: number;
  /** Emails that are always on the access list, as admins. */
  adminEmails: string[];
  providerAudio: "url" | "upload";
  convert: "server" | "client";
  /** Time zone for dates in generated minutes. */
  timeZone: string;
  /**
   * "closed": only admins and the people they add can sign in (the access list). "open": anyone
   * who proves they control an email gets an account (docs/adr/0010-open-signup.md).
   */
  signup: "open" | "closed";
  /** Privacy notice and terms of use, linked from the sign-in screens when set (https only). */
  privacyUrl: string | null;
  termsUrl: string | null;
  /** Audio a person who signed up on their own may keep stored, in bytes; 0 is no limit. */
  signupAudioBytes: number;
  /** Audio the whole server may keep stored, in bytes (a free storage plan); 0 is no limit. */
  audioStorageBytes: number;
  /**
   * An account for app reviewers (Apple's App Review cannot read our emails): this email signs in
   * with this code instead of the emailed one. Both must be set, the code at least 12 characters.
   */
  review: { email: string; code: string } | null;
}

export const DEFAULT_MAX_AUDIO_MB = 95; // under the 100 MB request limit of Cloudflare's free plan

const MB = 1024 * 1024;
const httpsUrl = (v: string | undefined) => (v && /^https:\/\/[^\s]+$/.test(v.trim()) ? v.trim() : null);
const megabytes = (v: string | undefined) => Math.max(0, Math.floor(Number(v) || 0)) * MB;

function reviewAccount(env: EnvVars): Config["review"] {
  const email = (env.MINUTECA_REVIEW_EMAIL || "").trim().toLowerCase();
  const code = normalizeCode(env.MINUTECA_REVIEW_CODE || "");
  return email.includes("@") && code.length >= 12 ? { email, code } : null;
}

/** Sign-in codes as people type them: spaces and dashes do not matter, nor does case. */
export function normalizeCode(code: string): string {
  return code.replace(/[\s-]/g, "").toUpperCase();
}

export function appConfig(env: EnvVars, fallbackOrigin: string, defaultConvert: "server" | "client" = "server"): Config {
  const origin = (env.MINUTECA_ORIGIN || fallbackOrigin).replace(/\/$/, "");
  const local = /^http:\/\/(localhost|127\.|\[::1\])/.test(origin) || !origin.startsWith("https://");
  const providerAudio = env.MINUTECA_PROVIDER_AUDIO === "url" || env.MINUTECA_PROVIDER_AUDIO === "upload" ? env.MINUTECA_PROVIDER_AUDIO : local ? "upload" : "url";
  return {
    origin,
    coreSha: env.LZNO_CORE_SHA || "dev",
    retentionDays: env.MINUTECA_RETENTION_DAYS === "0" ? 0 : Math.max(1, Math.min(365, Number(env.MINUTECA_RETENTION_DAYS) || 30)),
    localMode: env.MINUTECA_LOCAL_MODE === "1",
    maxAudioBytes: Math.max(1, Number(env.MINUTECA_MAX_AUDIO_MB) || DEFAULT_MAX_AUDIO_MB) * 1024 * 1024,
    adminEmails: (env.MINUTECA_ADMIN_EMAILS || "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
    providerAudio,
    timeZone: env.MINUTECA_TZ || "America/Costa_Rica",
    convert: env.MINUTECA_CONVERT === "client" || env.MINUTECA_CONVERT === "server" ? env.MINUTECA_CONVERT : defaultConvert,
    signup: env.MINUTECA_SIGNUP === "open" ? "open" : "closed",
    privacyUrl: httpsUrl(env.MINUTECA_PRIVACY_URL),
    termsUrl: httpsUrl(env.MINUTECA_TERMS_URL),
    signupAudioBytes: megabytes(env.MINUTECA_SIGNUP_AUDIO_MB),
    audioStorageBytes: megabytes(env.MINUTECA_AUDIO_STORAGE_MB),
    review: reviewAccount(env),
  };
}

/** MAIL_PROVIDER: "console" prints sign-in links (local default); "resend" sends them. */
export function mailFrom(env: EnvVars, defaultProvider: "console" | "resend"): Mail {
  const provider = env.MAIL_PROVIDER || defaultProvider;
  if (provider === "console") return consoleMail();
  if (provider === "resend") {
    const key = env.RESEND_API_KEY;
    const from = env.MAIL_FROM;
    if (!key || !from) {
      return {
        send: async () => {
          throw new Error("mail: RESEND_API_KEY and MAIL_FROM are required with MAIL_PROVIDER=resend");
        },
      };
    }
    return resendMail(key, from);
  }
  throw new Error(`unknown MAIL_PROVIDER ${provider}`);
}

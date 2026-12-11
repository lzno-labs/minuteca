// HTTP API and static files of minuteca. Runs unchanged on Node (node.ts) and Workers (worker.ts).
import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { normalizeCode, type Config } from "./config.ts";
import { challengeMatches, randomToken, sha256Hex, TOKEN_RE } from "./crypto.ts";
import { audioKey, parseRange, rawKey, type FileRange, type Files, type StoredFile } from "./files/files.ts";
import { pickLanguage, t } from "./i18n.ts";
import { isKeyVendor, plausibleKey, type KeyVault } from "./keys.ts";
import { isLlmProvider, LLM_PROVIDERS, LlmError, MODEL_RE, type LlmAdapter, type LlmProviderId } from "./llm/llm.ts";
import { autoMinutes, autoNames, generateMinutes, MinutesError, modelFor, reviseMinutes, suggestSpeakers, type MinutesDeps } from "./minutes.ts";
import type { Limiter } from "./limits.ts";
import type { Mail } from "./mail/mail.ts";
import { AUTO_STEPS, type ChatTurnRow, type ImportedMinutes, isAutoStep, isConsentId, isMinutesKeep, KEEP, MAX_MINUTES_VERSIONS, monthOf, type MeetingRow, type MinutesRow, type Role, type Store, type TranscriptVersionRow, type User } from "./storage/store.ts";
import {
  completeFromCallback,
  dropAudioIfAsked,
  finishTranscript,
  forgetJob,
  hostedRemaining,
  jobByToken,
  refreshJob,
  startTranscription,
  TranscriptionError,
  type HostedKeys,
  type TranscriptionDeps,
} from "./transcription.ts";
import { isProvider, isTranscript, PROVIDERS, ProviderError, withSpeakers, type Provider, type Transcriber } from "./transcriber/transcriber.ts";

export interface Deps {
  store: Store;
  files: Files;
  mail: Mail;
  vault: KeyVault | null;
  hosted: HostedKeys | null;
  transcribers: Record<Provider, Transcriber>;
  /** Language models for names and minutes; "local" only when the administrator set it up. */
  llm: Partial<Record<LlmProviderId, LlmAdapter>>;
  limits: { login: Limiter; token: Limiter; llm: Limiter };
  config: Config;
  now: () => number;
  /** Client IP for rate limits, as reported by the platform (never a header the client controls). */
  clientIp: (req: Request) => string;
  /** Static files of the web app (dist/). */
  assets?: (req: Request) => Promise<Response>;
}

type Env = { Variables: { user: User; lang: string; auth: "cookie" | "bearer" } };
type C = Context<Env>;

const LOGIN_MINUTES = 30;
const WEB_SESSION_DAYS = 30;
const APP_SESSION_DAYS = 90;
/** Wrong sign-in codes allowed per emailed link before the link stops working. */
const CODE_TRIES = 5;
const CODE_DIGITS = 8;

/** The code that goes with an emailed link: CODE_DIGITS random digits, without modulo bias. */
export function signInCode(): string {
  let out = "";
  while (out.length < CODE_DIGITS) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 250 && out.length < CODE_DIGITS) out += String(b % 10);
  }
  return out;
}
/** Only this is stored: the code salted with its link's hash. */
const codeHash = (tokenHash: string, code: string) => sha256Hex(`${tokenHash}:${normalizeCode(code)}`);
const MINUTE = 60_000;
const DAY = 86_400_000;
const EMAIL_RE = /^[^\s@<>()",;]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const LANGUAGE_RE = /^(multi|[a-z]{2,3}(-[A-Za-z]{2,4})?)$/;
const AUDIO_TYPE_RE = /^(audio|video)\/[\w.+-]{1,60}$/;
const SOURCES = new Set(["web", "import", "ios"]);
const MAX_INSTRUCTIONS = 2000;
const MAX_MINUTES = 200_000;

export function transcriptVersionJson(v: TranscriptVersionRow) {
  let speakerNames: Record<string, string> = {};
  try {
    speakerNames = JSON.parse(v.speaker_names) as Record<string, string>;
  } catch {
    speakerNames = {};
  }
  return { id: v.id, provider: v.provider, model: v.model, speakerNames, duration: v.duration, archivedAt: new Date(v.archived_at).toISOString() };
}

export function minutesJson(m: MinutesRow | null) {
  return m
    ? {
        id: m.id,
        body: m.body,
        provider: m.provider,
        model: m.model,
        edited: Boolean(m.edited),
        revisedWith: m.revised_with ?? null,
        canUndo: Number(m.undo_count) > 0,
        createdAt: new Date(m.created_at).toISOString(),
        updatedAt: new Date(m.updated_at).toISOString(),
      }
    : null;
}
/** A turn of the conversation about the minutes (docs/design/minutes-chat.md). */
export function chatTurnJson(x: ChatTurnRow) {
  return {
    id: x.id,
    minutesId: x.minutes_id,
    resultId: x.result_id,
    part: x.part,
    request: x.request,
    reply: x.reply,
    provider: x.provider,
    model: x.model,
    createdAt: new Date(x.created_at).toISOString(),
  };
}
/** D1 stores values of up to 2 MB; a 6 hour meeting is about 1 MB in our format. */
const MAX_TRANSCRIPT_BYTES = 1_900_000;
/** A meeting sent whole from the desktop app: its transcript and every version of its minutes. */
const MAX_IMPORT_BYTES = 4_500_000;

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Voice names as the person typed them ({ "0": "Ana" }); null when the shape is wrong. */
export function speakerNamesFrom(v: unknown): Record<string, string> | null {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) return null;
  const names: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) {
    if (!/^\d{1,2}$/.test(k) || typeof x !== "string") return null;
    const name = x.trim().slice(0, 100);
    if (name) names[k] = name;
  }
  return names;
}

/** Versions of the minutes sent with a meeting; null when one is not something minuteca would have made. */
export function importedMinutesFrom(v: unknown, now: number): ImportedMinutes[] | null {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_MINUTES_VERSIONS) return null;
  const out: ImportedMinutes[] = [];
  for (const item of v) {
    const x = (item ?? {}) as Record<string, unknown>;
    const created = Date.parse(String(x.createdAt));
    const updated = Date.parse(String(x.updatedAt ?? x.createdAt));
    if (typeof x.body !== "string" || !x.body.trim() || x.body.length > MAX_MINUTES) return null;
    if (!isLlmProvider(x.provider) || typeof x.model !== "string" || !MODEL_RE.test(x.model)) return null;
    if (!Number.isFinite(created) || created > now + 86_400_000) return null;
    out.push({ body: x.body, provider: x.provider, model: x.model, edited: x.edited === true, createdAt: created, updatedAt: Number.isFinite(updated) ? Math.min(updated, now) : created });
  }
  return out;
}

export function meetingJson(m: MeetingRow) {
  let speakerNames: Record<string, string> = {};
  try {
    speakerNames = JSON.parse(m.speaker_names) as Record<string, string>;
  } catch {
    speakerNames = {};
  }
  return {
    id: m.id,
    title: m.title,
    date: m.date,
    source: m.source,
    status: m.status,
    error: m.error,
    duration: m.duration,
    language: m.language,
    speakerNames,
    hasAudio: Boolean(m.audio_key),
    audioType: m.audio_type,
    audioBytes: m.audio_bytes,
    provider: m.provider,
    keySource: m.key_source,
    // Steps the app runs on its own once the transcript is here (docs/design/automatic-minutes-and-revisions.md).
    autoPending: m.status === "done" ? AUTO_STEPS.filter((s) => (m.auto_pending ?? "").split(",").includes(s)) : [],
    createdAt: new Date(m.created_at).toISOString(),
    // null: kept until the person deletes it (desktop local mode).
    expiresAt: m.expires_at >= KEEP ? null : new Date(m.expires_at).toISOString(),
  };
}

export function createApp(deps: Deps) {
  const { store, files, config } = deps;
  const app = new Hono<Env>();
  const secure = config.origin.startsWith("https://");
  const cookieName = secure ? "__Host-minuteca" : "minuteca_session";
  const tdeps: TranscriptionDeps = {
    store,
    files,
    vault: deps.vault,
    hosted: deps.hosted,
    transcribers: deps.transcribers,
    now: deps.now,
    origin: config.origin,
    providerAudio: config.providerAudio,
    convert: config.convert,
  };
  const mdeps: MinutesDeps = { store, vault: deps.vault, llm: deps.llm, now: deps.now, timeZone: config.timeZone };

  const err = (c: C, status: number, code: string) => c.json({ error: code }, status as 400);
  const sameOrigin = (c: C) => {
    const origin = c.req.header("Origin");
    if (origin) return origin === config.origin;
    return c.req.header("Sec-Fetch-Site") === "same-origin";
  };
  const body = async <T,>(c: C): Promise<Partial<T>> => {
    try {
      const b = (await c.req.json()) as unknown;
      return b && typeof b === "object" ? (b as Partial<T>) : {};
    } catch {
      return {};
    }
  };

  // The desktop app's own server answers only requests addressed to it, so a web page cannot reach
  // it through a name that points at this computer (DNS rebinding). docs/adr/0009-desktop-local-mode.md
  const localHost = config.localMode ? new URL(config.origin).host : null;
  app.use("*", async (c, next) => {
    if (localHost && (c.req.header("Host") ?? new URL(c.req.url).host) !== localHost) return c.text("", 421);
    await next();
  });

  app.use("*", async (c, next) => {
    c.set("lang", pickLanguage(c.req.header("Accept-Language")));
    await next();
    c.res.headers.set("X-Content-Type-Options", "nosniff");
    c.res.headers.set("Referrer-Policy", "no-referrer");
    c.res.headers.set("Permissions-Policy", "microphone=(self), camera=(), geolocation=()");
    if (!c.res.headers.has("Content-Security-Policy")) c.res.headers.set("Content-Security-Policy", CSP);
    if (secure) c.res.headers.set("Strict-Transport-Security", "max-age=31536000");
    // API answers are never cached, unless a route says otherwise (audio).
    if (c.req.path.startsWith("/api/") && !c.res.headers.has("Cache-Control")) c.res.headers.set("Cache-Control", "no-store");
  });

  app.get("/health", (c) => c.json({ ok: true, core: config.coreSha }));

  /* ---------- sign in (docs/adr/0003-access.md) ---------- */

  const canSignIn = async (email: string) => {
    if (config.adminEmails.includes(email) || config.review?.email === email) return true;
    const u = await store.userByEmail(email);
    // With open sign-up anyone can, except people an admin blocked.
    if (config.signup === "open") return u?.role !== "removed";
    return Boolean(u && u.role !== "removed");
  };

  app.post("/api/auth/link", async (c) => {
    // The desktop app's own server has one person, made by the app: nobody signs in by email.
    if (config.localMode) return err(c, 403, "local_mode");
    const b = await body<{ email: string; client: string; challenge: string; device: string }>(c);
    const email = String(b.email ?? "").trim().toLowerCase();
    const client = b.client === "app" ? "app" : "web";
    // Apps: the iPhone recorder, or the desktop app (ADR 0005). Same flow, other words in the mail and page.
    const desktop = client === "app" && b.device === "desktop";
    if (!EMAIL_RE.test(email)) return err(c, 400, "invalid_email");
    if (client === "web" && !sameOrigin(c)) return err(c, 403, "bad_origin");
    const challenge = client === "app" ? String(b.challenge ?? "") : null;
    if (client === "app" && !/^[A-Za-z0-9_-]{43}$/.test(challenge!)) return err(c, 400, "invalid_challenge");
    const ip = deps.clientIp(c.req.raw);
    if (!(await deps.limits.login.allow(`ip:${ip}`)) || !(await deps.limits.login.allow(`email:${email}`))) return err(c, 429, "too_many");
    // Same answer whether the email is on the access list or not.
    if (await canSignIn(email)) {
      const token = randomToken();
      const tokenHash = await sha256Hex(token);
      const code = signInCode();
      await store.addLoginToken(tokenHash, email, client, challenge, deps.now() + LOGIN_MINUTES * MINUTE, await codeHash(tokenHash, code));
      // The reviewers' account signs in with its fixed code: nobody reads that inbox.
      if (config.review?.email === email) return c.json({ ok: true });
      const link = `${config.origin}/acceso?t=${token}${desktop ? "&app=desktop" : client === "app" ? "&app=1" : ""}`;
      const lang = c.get("lang");
      try {
        await deps.mail.send({
          to: email,
          subject: t(lang, "mail.signIn.subject"),
          text: t(lang, desktop ? "mail.signIn.bodyDesktop" : client === "app" ? "mail.signIn.bodyApp" : "mail.signIn.body", { link, code: `${code.slice(0, 4)} ${code.slice(4)}`, minutes: LOGIN_MINUTES }),
        });
      } catch (e) {
        console.error("mail", (e as Error).message);
        return err(c, 502, "mail_failed");
      }
    }
    return c.json({ ok: true });
  });

  /** Creates or upgrades the user row of an email that proved it controls its inbox. */
  const userForEmail = async (email: string) => {
    const isAdmin = config.adminEmails.includes(email);
    const existing = await store.userByEmail(email);
    if (existing && existing.role !== "removed") return isAdmin && existing.role !== "admin" ? store.saveUser(email, "admin", null, deps.now()) : existing;
    if (isAdmin) return store.saveUser(email, "admin", null, deps.now());
    // Open sign-up: a new email gets its own account. Someone an admin blocked stays out.
    if (!existing && (config.signup === "open" || config.review?.email === email)) return store.addSignup(email, deps.now());
    return null;
  };

  const startWebSession = async (c: C, userId: string) => {
    const session = randomToken();
    await store.addSession(await sha256Hex(session), userId, "web", deps.now(), deps.now() + WEB_SESSION_DAYS * DAY);
    setCookie(c, cookieName, session, { path: "/", httpOnly: true, secure, sameSite: "Lax", maxAge: WEB_SESSION_DAYS * 86_400 });
    return c.json({ ok: true });
  };
  const startAppSession = async (c: C, user: User) => {
    const session = randomToken();
    const expiresAt = deps.now() + APP_SESSION_DAYS * DAY;
    await store.addSession(await sha256Hex(session), user.id, "app", deps.now(), expiresAt);
    return c.json({ token: session, email: user.email, expiresAt: new Date(expiresAt).toISOString() });
  };

  app.post("/api/auth/session", async (c) => {
    if (!sameOrigin(c)) return err(c, 403, "bad_origin");
    if (!(await deps.limits.token.allow(`ip:${deps.clientIp(c.req.raw)}`))) return err(c, 429, "too_many");
    const token = String((await body<{ token: string }>(c)).token ?? "");
    const row = TOKEN_RE.test(token) ? await store.takeLoginToken(await sha256Hex(token), deps.now()) : null;
    if (!row || row.client !== "web") return err(c, 400, "link_expired");
    const user = await userForEmail(row.email);
    if (!user) return err(c, 403, "not_allowed");
    return startWebSession(c, user.id);
  });

  app.post("/api/auth/app-token", async (c) => {
    if (!(await deps.limits.token.allow(`ip:${deps.clientIp(c.req.raw)}`))) return err(c, 429, "too_many");
    const b = await body<{ token: string; verifier: string }>(c);
    const token = String(b.token ?? "");
    const row = TOKEN_RE.test(token) ? await store.takeLoginToken(await sha256Hex(token), deps.now()) : null;
    if (!row || row.client !== "app" || !row.challenge || !(await challengeMatches(String(b.verifier ?? ""), row.challenge))) {
      return err(c, 400, "link_expired");
    }
    const user = await userForEmail(row.email);
    if (!user) return err(c, 403, "not_allowed");
    return startAppSession(c, user);
  });

  /**
   * The code in the same email, typed instead of opening the link (the email was read on another
   * device). Web: starts a cookie session. Apps: also need their verifier, as with the link.
   */
  app.post("/api/auth/code", async (c) => {
    const b = await body<{ email: string; code: string; client: string; verifier: string }>(c);
    const email = String(b.email ?? "").trim().toLowerCase();
    const client = b.client === "app" ? "app" : "web";
    if (client === "web" && !sameOrigin(c)) return err(c, 403, "bad_origin");
    const ip = deps.clientIp(c.req.raw);
    if (!(await deps.limits.token.allow(`ip:${ip}`)) || !(await deps.limits.token.allow(`code:${email}`))) return err(c, 429, "too_many");
    const code = normalizeCode(String(b.code ?? "")).slice(0, 64);
    const row = EMAIL_RE.test(email) && code ? await store.latestLoginToken(email, client, deps.now()) : null;
    if (!row?.code_hash) return err(c, 400, "code_invalid");
    const review = config.review?.email === email ? config.review : null;
    const good = review ? (await sha256Hex(code)) === (await sha256Hex(review.code)) : (await codeHash(row.token_hash, code)) === row.code_hash;
    if (!good) {
      await store.failLoginCode(row.token_hash, CODE_TRIES);
      return err(c, 400, "code_invalid");
    }
    // Single use, like the link it came with.
    if (!(await store.takeLoginToken(row.token_hash, deps.now()))) return err(c, 400, "code_invalid");
    if (client === "app" && (!row.challenge || !(await challengeMatches(String(b.verifier ?? ""), row.challenge)))) return err(c, 400, "code_invalid");
    const user = await userForEmail(email);
    if (!user) return err(c, 403, "not_allowed");
    return client === "app" ? startAppSession(c, user) : startWebSession(c, user.id);
  });

  /** What the sign-in screens need before there is a session. */
  app.get("/api/info", (c) =>
    c.json({
      signup: config.localMode ? "closed" : config.signup,
      privacyUrl: config.privacyUrl,
      termsUrl: config.termsUrl,
      localMode: config.localMode,
    }),
  );

  const sessionToken = (c: C): { token: string; via: "cookie" | "bearer" } | null => {
    const h = c.req.header("Authorization");
    if (h?.startsWith("Bearer ")) return { token: h.slice(7).trim(), via: "bearer" };
    const cookie = getCookie(c, cookieName);
    return cookie ? { token: cookie, via: "cookie" } : null;
  };

  app.post("/api/auth/logout", async (c) => {
    const s = sessionToken(c);
    if (s?.via === "cookie" && !sameOrigin(c)) return err(c, 403, "bad_origin");
    if (s && TOKEN_RE.test(s.token)) await store.deleteSession(await sha256Hex(s.token));
    deleteCookie(c, cookieName, { path: "/", secure });
    return c.json({ ok: true });
  });

  /* ---------- everything below needs a session ---------- */

  const authed = new Hono<Env>();
  authed.use("*", async (c, next) => {
    const s = sessionToken(c);
    const user = s && TOKEN_RE.test(s.token) ? await store.sessionUser(await sha256Hex(s.token), deps.now()) : null;
    if (!user) return err(c, 401, "signed_out");
    // Cookies are sent by the browser on its own; bearer tokens are not, so only cookies need the origin check.
    if (s!.via === "cookie" && !["GET", "HEAD"].includes(c.req.method) && !sameOrigin(c)) return err(c, 403, "bad_origin");
    c.set("user", user);
    c.set("auth", s!.via);
    await next();
  });

  authed.get("/me", async (c) => {
    const user = c.get("user");
    const month = monthOf(deps.now());
    const keys = await store.providerKeys(user.id);
    const left = await hostedRemaining(tdeps, user);
    const hostedOn = Boolean(left);
    return c.json({
      email: user.email,
      role: user.role,
      signup: user.signup,
      provider: user.provider,
      consents: user.consents,
      keysEnabled: Boolean(deps.vault),
      deleteAudio: user.deleteAudio,
      providers: PROVIDERS.map((id) => {
        const k = keys.find((x) => x.provider === id);
        return { id, ownKey: k ? { last4: k.last4, addedAt: new Date(k.created_at).toISOString() } : null, hosted: hostedOn && Boolean(deps.hosted?.key(id)) };
      }),
      usage: {
        month,
        ownSeconds: await store.usedSeconds(month, "own", user.id),
        hostedSeconds: await store.usedSeconds(month, "hosted", user.id),
      },
      // A person with their own cap sees that one ("your free hour"); others see the shared pool.
      hosted: left
        ? left.person !== null
          ? { scope: "person", remainingSeconds: Math.min(left.person, left.pool), capSeconds: left.allowance.personSeconds! }
          : { scope: "pool", remainingSeconds: left.pool, capSeconds: left.allowance.poolSeconds }
        : null,
      llm: {
        provider: user.llmProvider,
        instructions: user.minutesInstructions,
        auto: user.autoSteps,
        // When asking for changes: a new version each time, and how many versions are kept.
        newVersion: user.minutesNewVersion,
        keep: user.minutesKeep,
        providers: LLM_PROVIDERS.filter((id) => deps.llm[id]).map((id) => {
          const adapter = deps.llm[id]!;
          const k = keys.find((x) => x.provider === id);
          return {
            id,
            needsKey: adapter.needsKey,
            ownKey: k ? { last4: k.last4, addedAt: new Date(k.created_at).toISOString() } : null,
            model: modelFor(user, adapter),
            defaultModel: adapter.defaultModel,
          };
        }),
        usage: await store.llmUsageOf(user.id, month),
      },
      retentionDays: config.retentionDays,
      maxAudioBytes: config.maxAudioBytes,
      localMode: config.localMode,
      signupOpen: config.signup === "open",
      privacyUrl: config.privacyUrl,
      termsUrl: config.termsUrl,
    });
  });

  /**
   * Deletes the account and everything in it: meetings, audio, transcripts, minutes, keys and
   * sessions (Ley 8968, supresión; App Store guideline 5.1.1). The person types their email to
   * confirm. The usage ledger keeps only minutes per month, without the email.
   */
  authed.delete("/me", async (c) => {
    if (config.localMode) return err(c, 403, "local_mode");
    const user = c.get("user");
    const b = await body<{ email: string }>(c);
    if (String(b.email ?? "").trim().toLowerCase() !== user.email) return err(c, 400, "confirm_email");
    for (const m of await store.meetingsOf(user.id)) {
      // A job still running: ask the provider to forget it, when it can (best effort).
      if (m.status === "transcribing") await forgetJob(tdeps, m).catch(() => {});
      if (m.audio_key) await files.delete(m.audio_key);
      await files.delete(rawKey(m.user_id, m.id));
      await store.deleteMeeting(m.user_id, m.id);
    }
    await store.deleteAccount(user.id, user.email);
    deleteCookie(c, cookieName, { path: "/", secure });
    return c.json({ ok: true });
  });

  authed.put("/me/provider", async (c) => {
    const p = (await body<{ provider: string }>(c)).provider;
    if (!isProvider(p)) return err(c, 400, "invalid_provider");
    await store.setProvider(c.get("user").id, p);
    return c.json({ ok: true });
  });

  /** Delete the cloud copy of the audio once its transcript is saved (docs/design/delete-cloud-audio.md). */
  authed.put("/me/audio", async (c) => {
    const b = await body<{ deleteAudio: unknown }>(c);
    if (typeof b.deleteAudio !== "boolean") return err(c, 400, "invalid_setting");
    await store.setDeleteAudio(c.get("user").id, b.deleteAudio);
    return c.json({ deleteAudio: b.deleteAudio });
  });

  /** Permission to send audio to a provider: nothing leaves towards an AI without it. */
  authed.put("/me/consents", async (c) => {
    const b = await body<{ provider: string; granted: boolean }>(c);
    if (!isConsentId(b.provider)) return err(c, 400, "invalid_provider");
    const user = c.get("user");
    const id = b.provider;
    const next = b.granted === true ? [...user.consents, id] : user.consents.filter((p) => p !== id);
    await store.setConsents(user.id, next);
    return c.json({ consents: [...new Set(next)] });
  });

  /**
   * Language model for names and minutes, a model per provider, the person's instructions, what runs
   * on its own, and what a change asked for does: a new version or not, and how many are kept.
   */
  authed.put("/me/llm", async (c) => {
    const user = c.get("user");
    const b = await body<{ provider: string | null; models: Record<string, unknown>; instructions: string; auto: unknown; newVersion: unknown; keep: unknown }>(c);
    if (b.auto !== undefined && (!Array.isArray(b.auto) || !b.auto.every(isAutoStep))) return err(c, 400, "invalid_auto");
    if ((b.newVersion !== undefined && typeof b.newVersion !== "boolean") || (b.keep !== undefined && !isMinutesKeep(b.keep))) return err(c, 400, "invalid_setting");
    let provider = user.llmProvider;
    if (b.provider === null) provider = null;
    else if (b.provider !== undefined) {
      if (!isLlmProvider(b.provider) || !deps.llm[b.provider]) return err(c, 400, "invalid_provider");
      provider = b.provider;
    }
    const models = { ...user.llmModels };
    if (b.models && typeof b.models === "object") {
      for (const [k, v] of Object.entries(b.models)) {
        if (!isLlmProvider(k)) return err(c, 400, "invalid_provider");
        if (v === "" || v === null) delete models[k];
        else if (typeof v === "string" && MODEL_RE.test(v.trim())) models[k] = v.trim();
        else return err(c, 400, "invalid_model");
      }
    }
    let instructions = user.minutesInstructions;
    if (typeof b.instructions === "string") instructions = b.instructions.trim().slice(0, MAX_INSTRUCTIONS);
    await store.setLlmSettings(user.id, { provider, models, instructions });
    if (Array.isArray(b.auto)) await store.setAutoSteps(user.id, b.auto.filter(isAutoStep));
    if (b.newVersion !== undefined || b.keep !== undefined) {
      await store.setMinutesChange(user.id, { newVersion: typeof b.newVersion === "boolean" ? b.newVersion : user.minutesNewVersion, keep: isMinutesKeep(b.keep) ? b.keep : user.minutesKeep });
    }
    return c.json({ ok: true });
  });

  /* ---------- own provider keys (docs/design/own-provider-keys.md) ---------- */

  authed.put("/keys/:provider", async (c) => {
    if (!deps.vault) return err(c, 503, "keys_disabled");
    const provider = c.req.param("provider") ?? "";
    const key = (await body<{ key: string }>(c)).key;
    if (!isKeyVendor(provider) || !plausibleKey(provider, key)) return err(c, 400, "invalid_key");
    if (!(await deps.limits.token.allow(`key:${c.get("user").id}`))) return err(c, 429, "too_many");
    // One key per vendor: OpenAI's serves transcription and minutes alike.
    const checker = isProvider(provider) ? deps.transcribers[provider] : isLlmProvider(provider) ? deps.llm[provider] : undefined;
    if (!checker) return err(c, 400, "invalid_provider");
    let ok: boolean;
    try {
      ok = await checker.checkKey(key);
    } catch (e) {
      if (e instanceof LlmError && e.code === "region") return err(c, 502, "llm_region");
      return err(c, 502, "provider_unavailable");
    }
    if (!ok) return err(c, 400, "invalid_key");
    const user = c.get("user");
    await store.saveProviderKey(user.id, provider, await deps.vault.seal(user.id, provider, key), deps.now());
    return c.json({ provider, last4: key.slice(-4) });
  });

  authed.delete("/keys/:provider", async (c) => {
    const provider = c.req.param("provider") ?? "";
    if (!isKeyVendor(provider)) return err(c, 400, "invalid_provider");
    await store.deleteProviderKey(c.get("user").id, provider);
    return c.json({ ok: true });
  });

  /* ---------- meetings ---------- */

  authed.get("/meetings", async (c) => c.json({ meetings: (await store.listMeetings(c.get("user").id)).map(meetingJson) }));

  authed.post("/meetings", async (c) => {
    const user = c.get("user");
    const b = await body<{ id: string; title: string; date: string; source: string; duration: number }>(c);
    const id = String(b.id ?? "");
    if (!ID_RE.test(id)) return err(c, 400, "invalid_id");
    const existing = await store.meetingById(id);
    if (existing) return existing.user_id === user.id ? c.json(meetingJson(existing)) : err(c, 409, "id_taken");
    const parsed = new Date(String(b.date ?? ""));
    const date = Number.isNaN(parsed.getTime()) ? new Date(deps.now()) : parsed;
    const duration = Number(b.duration);
    await store.createMeeting({
      id,
      userId: user.id,
      title: String(b.title ?? "").trim().slice(0, 200) || date.toISOString().slice(0, 16).replace("T", " "),
      date: date.toISOString(),
      source: SOURCES.has(String(b.source)) ? String(b.source) : "web",
      duration: Number.isFinite(duration) && duration > 0 ? Math.min(duration, 86_400) : 0,
      now: deps.now(),
      retentionDays: config.retentionDays,
    });
    return c.json(meetingJson((await store.meeting(user.id, id))!), 201);
  });

  const ownMeeting = async (c: C) => {
    const id = c.req.param("id") ?? "";
    return ID_RE.test(id) ? store.meeting(c.get("user").id, id) : null;
  };

  authed.get("/meetings/:id", async (c) => {
    let m = await ownMeeting(c);
    if (!m) return err(c, 404, "not_found");
    if (m.status === "transcribing") {
      await refreshJob(tdeps, m);
      m = (await ownMeeting(c))!;
    }
    // The transcript goes out as stored, without parsing it again (CPU-limited hosts).
    const transcript = m.status === "done" ? await store.transcriptText(m.id) : null;
    const versions = await store.minutesList(m.id);
    // minutes: the newest version (what most screens show); minutesVersions: all of them, newest first.
    // minutesChat: the conversation about them, oldest first.
    // transcriptVersions: earlier transcripts, without their text (it can be large).
    const transcriptVersions = (await store.transcriptVersions(m.id)).map(transcriptVersionJson);
    const minutesChat = (await store.minutesChat(m.id)).map(chatTurnJson);
    const head = JSON.stringify({ ...meetingJson(m), minutes: minutesJson(versions[0] ?? null), minutesVersions: versions.map(minutesJson), minutesChat, transcriptVersions });
    return new Response(`${head.slice(0, -1)},"transcript":${transcript ?? "null"}}`, { headers: { "Content-Type": "application/json; charset=utf-8" } });
  });

  authed.patch("/meetings/:id", async (c) => {
    const m = await ownMeeting(c);
    if (!m) return err(c, 404, "not_found");
    const b = await body<{ title: string; speakerNames: Record<string, unknown>; speakers: number[] }>(c);
    const changes: { title?: string; speakerNames?: Record<string, string> } = {};
    if (typeof b.title === "string") changes.title = b.title.trim().slice(0, 200) || m.title;
    if (b.speakerNames && typeof b.speakerNames === "object") {
      const names: Record<string, string> = {};
      for (const [k, v] of Object.entries(b.speakerNames).slice(0, 100)) {
        if (/^\d{1,2}$/.test(k) && typeof v === "string") names[k] = v.trim().slice(0, 100);
      }
      changes.speakerNames = names;
    }
    await store.updateMeeting(m.user_id, m.id, changes);
    if (b.speakers !== undefined) {
      const current = await store.transcript(m.id);
      const next = current && isTranscript(current) ? withSpeakers(current, b.speakers) : null;
      if (!next) return err(c, 400, "invalid_speakers");
      await store.saveTranscript(m.id, next);
    }
    return c.json(meetingJson((await ownMeeting(c))!));
  });

  authed.delete("/meetings/:id", async (c) => {
    const m = await ownMeeting(c);
    if (!m) return err(c, 404, "not_found");
    if (m.audio_key) await files.delete(m.audio_key);
    await files.delete(rawKey(m.user_id, m.id));
    await store.deleteMeeting(m.user_id, m.id);
    return c.json({ ok: true });
  });

  authed.put("/meetings/:id/audio", async (c) => {
    const m = await ownMeeting(c);
    if (!m) return err(c, 404, "not_found");
    if (m.status === "transcribing" || m.status === "done") return err(c, 409, "already_transcribed");
    const type = (c.req.header("Content-Type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!AUDIO_TYPE_RE.test(type)) return err(c, 415, "not_audio");
    const size = Number(c.req.header("Content-Length"));
    if (!Number.isInteger(size) || size <= 0) return err(c, 411, "length_required");
    if (size > config.maxAudioBytes) return err(c, 413, "too_large");
    // Storage caps (a free storage plan): per person who signed up on their own, and for the server.
    if (config.signupAudioBytes > 0 && c.get("user").signup && (await store.audioBytes(m.user_id, m.id)) + size > config.signupAudioBytes) {
      return err(c, 507, "storage_full");
    }
    if (config.audioStorageBytes > 0 && (await store.audioBytes(null, m.id)) + size > config.audioStorageBytes) return err(c, 503, "server_full");
    const stream = c.req.raw.body;
    if (!stream) return err(c, 400, "empty");
    const key = audioKey(m.user_id, m.id);
    try {
      await files.put(key, stream, type, size);
    } catch (e) {
      console.error("upload", m.id, (e as Error).message);
      return err(c, 400, "upload_incomplete");
    }
    const duration = Number(c.req.header("X-Audio-Duration"));
    await store.setAudio(m.user_id, m.id, key, type, size, Number.isFinite(duration) && duration > 0 ? Math.min(duration, 86_400) : null);
    // The iPhone recorder only uploads: its recordings are transcribed right away when the person
    // already allowed their provider (the permission dialog says so). Without it, they wait.
    if (m.source === "ios" && (m.status === "created" || m.status === "uploaded")) {
      const job = autoTranscribe(tdeps, m.user_id, m.id);
      try {
        c.executionCtx.waitUntil(job);
      } catch {
        // Node has no execution context: the promise simply runs on.
      }
    }
    return c.json(meetingJson((await ownMeeting(c))!));
  });

  const sendAudio = (c: C, key: string) => sendFile(c, (range) => files.get(key, range), { "Cache-Control": "private, no-store" });

  authed.get("/meetings/:id/audio", async (c) => {
    const m = await ownMeeting(c);
    if (!m?.audio_key) return err(c, 404, "not_found");
    return sendAudio(c, m.audio_key);
  });

  authed.delete("/meetings/:id/audio", async (c) => {
    const m = await ownMeeting(c);
    if (!m?.audio_key) return err(c, 404, "not_found");
    if (m.status === "transcribing") return err(c, 409, "busy");
    await files.delete(m.audio_key);
    await store.clearAudio(m.user_id, m.id);
    return c.json(meetingJson((await ownMeeting(c))!));
  });

  authed.post("/meetings/:id/transcribe", async (c) => {
    const user = c.get("user");
    const b = await body<{ provider: string; language: string; again: boolean }>(c);
    const provider = b.provider === undefined ? user.provider : b.provider;
    if (!isProvider(provider)) return err(c, 400, "invalid_provider");
    let language = typeof b.language === "string" && LANGUAGE_RE.test(b.language) ? b.language : undefined;
    if (language === "multi" && provider !== "deepgram") language = undefined;
    try {
      const m = await startTranscription(tdeps, user, c.req.param("id") ?? "", { provider, language, again: b.again === true });
      return c.json(meetingJson(m));
    } catch (e) {
      if (e instanceof TranscriptionError) return err(c, e.status, e.code);
      throw e;
    }
  });

  /* ---------- provider answers converted in the browser (convert: "client") ---------- */

  authed.get("/meetings/:id/raw", async (c) => {
    const m = await ownMeeting(c);
    if (!m || m.status !== "converting") return err(c, 404, "not_found");
    const f = await files.get(rawKey(m.user_id, m.id));
    if (!f) return err(c, 404, "not_found");
    return new Response(f.body, { headers: { "Content-Type": "application/json", "Content-Length": String(f.size), "X-Provider": m.provider ?? "" } });
  });

  authed.put("/meetings/:id/transcript", async (c) => {
    const m = await ownMeeting(c);
    if (!m) return err(c, 404, "not_found");
    if (m.status !== "converting") return err(c, 409, "not_converting");
    if (Number(c.req.header("Content-Length") ?? 0) > MAX_TRANSCRIPT_BYTES) return err(c, 413, "too_large");
    const t = (await body<{ transcript: unknown }>(c)).transcript;
    if (!isTranscript(t) || t.provider !== m.provider || t.blocks.length > 50_000) return err(c, 400, "invalid_transcript");
    await finishTranscript(tdeps, m, t);
    return c.json(meetingJson((await ownMeeting(c))!));
  });

  /** Brings an earlier transcript back (with its voice names); the current one becomes a version. */
  authed.post("/meetings/:id/transcripts/:version/use", async (c) => {
    const m = await ownMeeting(c);
    const id = Number(c.req.param("version"));
    if (!m || !Number.isSafeInteger(id) || id <= 0) return err(c, 404, "not_found");
    if (!(await store.useTranscriptVersion(m.id, id, deps.now()))) return err(c, 404, "not_found");
    return c.json(meetingJson((await ownMeeting(c))!));
  });

  authed.delete("/meetings/:id/transcripts/:version", async (c) => {
    const m = await ownMeeting(c);
    const id = Number(c.req.param("version"));
    if (!m || !Number.isSafeInteger(id) || id <= 0 || !(await store.deleteTranscriptVersion(m.id, id))) return err(c, 404, "not_found");
    return c.json({ ok: true });
  });

  /**
   * A transcript made on the person's computer by the desktop app (ADR 0005). Nothing is paid or sent
   * to a provider, so no permission or key applies; the audio must be here and no cloud job running.
   */
  authed.put("/meetings/:id/transcript/local", async (c) => {
    const m = await ownMeeting(c);
    if (!m) return err(c, 404, "not_found");
    if (!m.audio_key || !["uploaded", "error", "done"].includes(m.status)) return err(c, 409, "not_ready");
    if (Number(c.req.header("Content-Length") ?? 0) > MAX_TRANSCRIPT_BYTES) return err(c, 413, "too_large");
    const t = (await body<{ transcript: unknown }>(c)).transcript;
    if (!isTranscript(t) || (t.provider as string) !== "local" || t.blocks.length > 50_000 || (!t.blocks.length && !t.duration)) {
      return err(c, 400, "invalid_transcript");
    }
    await store.finishLocal(m.id, t, deps.now());
    await dropAudioIfAsked(tdeps, m);
    return c.json(meetingJson((await ownMeeting(c))!));
  });

  /**
   * A meeting from the desktop app's local mode, sent to the person's account on their request
   * (docs/design/desktop-local-mode.md, phase 2): the transcript, voice names and minutes it already
   * has. The app creates the meeting and uploads its audio first; nothing is paid or run here.
   */
  authed.put("/meetings/:id/import", async (c) => {
    const m = await ownMeeting(c);
    if (!m) return err(c, 404, "not_found");
    if (m.status === "done") return err(c, 409, "already_uploaded");
    if (m.status === "transcribing" || m.status === "converting") return err(c, 409, "not_ready");
    if (Number(c.req.header("Content-Length") ?? 0) > MAX_IMPORT_BYTES) return err(c, 413, "too_large");
    const b = await body<{ transcript: unknown; speakerNames: unknown; minutes: unknown }>(c);
    const t = b.transcript;
    if (!isTranscript(t) || !(isProvider(t.provider) || (t.provider as string) === "local") || t.blocks.length > 50_000 || (!t.blocks.length && !t.duration)) {
      return err(c, 400, "invalid_transcript");
    }
    if (JSON.stringify(t).length > MAX_TRANSCRIPT_BYTES) return err(c, 413, "too_large");
    const names = speakerNamesFrom(b.speakerNames);
    if (!names) return err(c, 400, "invalid_speakers");
    const minutes = importedMinutesFrom(b.minutes, deps.now());
    if (!minutes) return err(c, 400, "invalid_minutes");
    if (!(await store.importTranscript(m.user_id, m.id, t, names, minutes, c.get("user").minutesKeep))) return err(c, 409, "already_uploaded");
    await dropAudioIfAsked(tdeps, m);
    return c.json(meetingJson((await ownMeeting(c))!));
  });

  /* ---------- language models: speaker names and minutes (docs/design/minutes-with-llm.md) ---------- */

  const llmRoute = async (c: C, fn: () => Promise<Response>) => {
    if (!(await deps.limits.llm.allow(`llm:${c.get("user").id}`))) return err(c, 429, "too_many");
    const work = (async () => {
      try {
        return await fn();
      } catch (e) {
        if (e instanceof MinutesError) return err(c, e.status, e.code);
        if (e instanceof LlmError) {
          // Provider, HTTP status and the provider's error type only (see LlmError): logged, and
          // shown as a detail the person can pass on.
          console.error("llm", e.code, e.message);
          return c.json({ error: `llm_${e.code}`, detail: e.message }, 502);
        }
        console.error("llm route", (e as Error).message);
        return err(c, 500, "generic");
      }
    })();
    return keepAlive(work);
  };

  // { provider } picks a configured model other than the default for this one generation.
  // { auto: true } runs the meeting's pending automatic step instead, once (answers { skipped: true } if it is not pending).
  authed.post("/meetings/:id/speakers/suggest", async (c) => {
    const { provider, auto } = await body<{ provider: unknown; auto: unknown }>(c);
    const id = c.req.param("id") ?? "";
    if (auto === true) return llmRoute(c, async () => c.json(await autoNames(mdeps, c.get("user"), id, c.get("lang"))));
    return llmRoute(c, async () => c.json(await suggestSpeakers(mdeps, c.get("user"), id, c.get("lang"), provider)));
  });

  authed.post("/meetings/:id/minutes", async (c) => {
    const { provider, auto } = await body<{ provider: unknown; auto: unknown }>(c);
    const id = c.req.param("id") ?? "";
    if (auto === true) {
      return llmRoute(c, async () => {
        const r = await autoMinutes(mdeps, c.get("user"), id, c.get("lang"));
        return c.json("skipped" in r ? r : minutesJson(r));
      });
    }
    return llmRoute(c, async () => c.json(minutesJson(await generateMinutes(mdeps, c.get("user"), id, c.get("lang"), provider))));
  });

  /** Stops what is left of the automatic steps for this meeting. */
  authed.delete("/meetings/:id/auto", async (c) => {
    const m = await ownMeeting(c);
    if (!m) return err(c, 404, "not_found");
    await store.clearAutoSteps(m.user_id, m.id);
    return c.json({ ok: true });
  });

  const versionId = (v: unknown) => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

  /**
   * One turn of the conversation about the minutes: a change to a version, all of it or one part,
   * or a question ({ instruction, part?, provider? }). Answers the version made or changed (the same
   * one when nothing changed) and the turn (docs/design/minutes-chat.md).
   */
  authed.post("/meetings/:id/minutes/:version/revise", async (c) => {
    const id = versionId(c.req.param("version"));
    if (!id) return err(c, 404, "not_found");
    const b = await body<{ instruction: unknown; part: unknown; provider: unknown }>(c);
    return llmRoute(c, async () => {
      const r = await reviseMinutes(mdeps, c.get("user"), c.req.param("id") ?? "", id, c.get("lang"), b);
      return c.json({ minutes: minutesJson(r.minutes), turn: chatTurnJson(r.turn) });
    });
  });

  /** Brings back the text before the last change (by hand or on request). */
  authed.post("/meetings/:id/minutes/:version/undo", async (c) => {
    const m = await ownMeeting(c);
    const id = versionId(c.req.param("version"));
    if (!m || !id) return err(c, 404, "not_found");
    const outcome = await store.undoMinutes(m.id, id, deps.now());
    if (outcome === "not_found") return err(c, 404, "not_found");
    if (outcome === "changed") return err(c, 409, "minutes_changed");
    return c.json(minutesJson(await store.minutes(m.id, id)));
  });

  /** Edits one version ({ id }), or the newest when no id is given. */
  authed.put("/meetings/:id/minutes", async (c) => {
    const m = await ownMeeting(c);
    if (!m) return err(c, 404, "not_found");
    const b = await body<{ body: string; id: unknown }>(c);
    if (typeof b.body !== "string" || !b.body.trim() || b.body.length > MAX_MINUTES) return err(c, 400, "invalid_minutes");
    const target = b.id === undefined ? (await store.minutes(m.id))?.id : versionId(b.id);
    const outcome = target ? await store.editMinutes(m.id, target, b.body, deps.now()) : "not_found";
    if (outcome === "not_found") return err(c, 404, "not_found");
    if (outcome === "changed") return err(c, 409, "minutes_changed");
    return c.json(minutesJson(await store.minutes(m.id, target!)));
  });

  authed.delete("/meetings/:id/minutes/:version", async (c) => {
    const m = await ownMeeting(c);
    const id = versionId(c.req.param("version"));
    if (!m || !id) return err(c, 404, "not_found");
    await store.deleteMinutes(m.id, id);
    return c.json({ ok: true });
  });

  /** All versions. */
  authed.delete("/meetings/:id/minutes", async (c) => {
    const m = await ownMeeting(c);
    if (!m) return err(c, 404, "not_found");
    await store.deleteMinutes(m.id);
    return c.json({ ok: true });
  });

  /* ---------- export everything: a person's data leaves in an open format ---------- */

  authed.get("/export", async (c) => {
    const user = c.get("user");
    const meetings = await store.listMeetings(user.id);
    // Transcripts are spliced in as stored text, so the export never parses them (CPU-limited hosts).
    const parts: string[] = [];
    for (const m of meetings) {
      const versions = await store.minutesList(m.id);
      const minutesChat = (await store.minutesChat(m.id)).map(chatTurnJson);
      const head = JSON.stringify({ ...meetingJson(m), audioUrl: m.audio_key ? `/api/meetings/${m.id}/audio` : null, minutes: minutesJson(versions[0] ?? null), minutesVersions: versions.map(minutesJson), minutesChat });
      const earlier = await store.transcriptVersionsText(m.id);
      parts.push(`${head.slice(0, -1)},"transcript":${(await store.transcriptText(m.id)) ?? "null"},"earlierTranscripts":[${earlier.join(",")}]}`);
    }
    const data = JSON.stringify({
      format: "minuteca-export",
      version: 1,
      exportedAt: new Date(deps.now()).toISOString(),
      account: { email: user.email, role: user.role, provider: user.provider, consents: user.consents, languageModel: user.llmProvider, minutesInstructions: user.minutesInstructions, automatic: user.autoSteps, minutesNewVersion: user.minutesNewVersion, minutesKeep: user.minutesKeep, deleteAudio: user.deleteAudio, keys: (await store.providerKeys(user.id)).map((k) => ({ provider: k.provider, last4: k.last4 })) },
      usage: await store.usageOf(user.id),
      languageModelUsage: await store.llmUsageOf(user.id),
      meetings: [],
    });
    return new Response(`${data.slice(0, -3)}[${parts.join(",")}]}`, {
      headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="minuteca-${new Date(deps.now()).toISOString().slice(0, 10)}.json"` },
    });
  });

  /* ---------- access list (admins) ---------- */

  const adminOnly = async (c: C, next: () => Promise<void>) => {
    if (c.get("user").role !== "admin") return err(c, 403, "not_admin");
    await next();
  };
  const usersJson = async () =>
    (await store.listUsers()).map((u) => ({
      email: u.email,
      role: u.role,
      addedBy: u.added_by,
      addedAt: new Date(u.created_at).toISOString(),
      fixed: config.adminEmails.includes(u.email),
      signup: u.signup,
    }));

  authed.get("/users", adminOnly, async (c) => c.json({ users: await usersJson() }));

  authed.post("/users", adminOnly, async (c) => {
    const b = await body<{ email: string; role: string }>(c);
    const email = String(b.email ?? "").trim().toLowerCase();
    const role: Role = b.role === "admin" ? "admin" : "member";
    if (!EMAIL_RE.test(email)) return err(c, 400, "invalid_email");
    if (email === c.get("user").email || config.adminEmails.includes(email)) return err(c, 400, "self");
    await store.saveUser(email, role, c.get("user").email, deps.now());
    return c.json({ users: await usersJson() });
  });

  authed.delete("/users/:email", adminOnly, async (c) => {
    const email = decodeURIComponent(c.req.param("email") ?? "").toLowerCase();
    if (email === c.get("user").email || config.adminEmails.includes(email)) return err(c, 400, "self");
    const u = await store.userByEmail(email);
    if (u) await store.removeUser(u.id);
    return c.json({ users: await usersJson() });
  });

  /* ---------- provider links (no session: the job token is the access) ---------- */

  app.on(["GET", "HEAD"], "/api/provider-audio/:id/:token", async (c) => {
    const m = await jobByToken(tdeps, c.req.param("id"), c.req.param("token"));
    if (!m?.audio_key) return err(c, 404, "not_found");
    return sendAudio(c, m.audio_key);
  });

  app.post("/api/provider-callback/:id/:token", async (c) => {
    const m = await jobByToken(tdeps, c.req.param("id"), c.req.param("token"));
    if (!m) return err(c, 404, "not_found");
    const payload = new Uint8Array(await c.req.arrayBuffer());
    if (!payload.byteLength) return err(c, 400, "invalid_body");
    await completeFromCallback(tdeps, m, payload);
    return c.json({ ok: true });
  });

  app.route("/api", authed);

  app.all("/api/*", (c) => err(c, 404, "not_found"));

  /* ---------- web app ---------- */

  app.get("*", async (c) => {
    if (!deps.assets) return c.text("minuteca API. Build the web app with `npm run build`.", 404);
    // Workers' asset responses have immutable headers; a copy lets the security headers be added.
    const r = await deps.assets(c.req.raw);
    return new Response(r.body, r);
  });

  app.onError((e, c) => {
    if (e instanceof ProviderError) return err(c, 502, e.code);
    console.error("server", e.message);
    return err(c, 500, "server_error");
  });

  return app;
}

/** Starts a transcription with the person's chosen provider if they allowed it and a key exists. */
export async function autoTranscribe(tdeps: TranscriptionDeps, userId: string, meetingId: string): Promise<void> {
  const user = await tdeps.store.userById(userId);
  if (!user || user.role === "removed" || !user.consents.includes(user.provider)) return;
  try {
    await startTranscription(tdeps, user, meetingId, { provider: user.provider });
  } catch (e) {
    // No key, cap reached, already running: the meeting stays "uploaded" for the web app to explain.
    if (!(e instanceof TranscriptionError)) console.error("auto transcription", meetingId, (e as Error).message);
  }
}

/** Retention (meetings, audio and transcripts after retentionDays), expired sign-in rows and stuck jobs. */
/**
 * Cloudflare closes a response that sends nothing for about 100 seconds, and minutes for a long meeting
 * can take longer. A quick answer goes out as is. A slow one starts at once with status 200, sends a
 * space every few seconds (JSON allows leading whitespace) and then the JSON; an error then carries
 * its real status in `errorStatus`, which the web client turns back into an error.
 */
/** A stored file with byte ranges (audio players ask for parts). */
export async function sendFile(c: { req: { header(name: string): string | undefined }; json(body: unknown, status?: number): Response }, get: (range?: FileRange) => Promise<StoredFile | null>, extra: Record<string, string>): Promise<Response> {
  const head = await get({ offset: 0, length: 1 });
  if (!head) return c.json({ error: "not_found" }, 404);
  head.body.cancel().catch(() => {});
  const range = parseRange(c.req.header("Range"), head.size);
  if (range === "invalid") return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${head.size}` } });
  const f = await get(range ?? undefined);
  if (!f) return c.json({ error: "not_found" }, 404);
  const headers = new Headers({ "Content-Type": f.contentType, "Accept-Ranges": "bytes", ...extra });
  if (f.range) {
    headers.set("Content-Range", `bytes ${f.range.offset}-${f.range.offset + f.range.length - 1}/${f.size}`);
    headers.set("Content-Length", String(f.range.length));
    return new Response(f.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(f.size));
  return new Response(f.body, { status: 200, headers });
}

export async function keepAlive(work: Promise<Response>, { after = 5_000, every = 15_000 } = {}): Promise<Response> {
  let wait: ReturnType<typeof setTimeout> | undefined;
  const quick = await Promise.race([work, new Promise<null>((resolve) => (wait = setTimeout(() => resolve(null), after)))]);
  clearTimeout(wait);
  if (quick) return quick;
  const encoder = new TextEncoder();
  let tick: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(" "));
      tick = setInterval(() => controller.enqueue(encoder.encode(" ")), every);
      work
        .then(async (res) => {
          const data = (await res.json().catch(() => ({ error: "generic" }))) as Record<string, unknown>;
          return res.ok ? data : { ...data, errorStatus: res.status };
        })
        .catch(() => ({ error: "generic", errorStatus: 500 }))
        .then((data) => {
          clearInterval(tick);
          controller.enqueue(encoder.encode(JSON.stringify(data)));
          controller.close();
        });
    },
    cancel() {
      clearInterval(tick);
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

export async function maintenance(deps: Deps): Promise<{ deleted: number }> {
  const now = deps.now();
  let deleted = 0;
  for (;;) {
    const batch = await deps.store.expiredMeetings(now);
    for (const m of batch) {
      if (m.audio_key) await deps.files.delete(m.audio_key);
      await deps.files.delete(rawKey(m.user_id, m.id));
      await deps.store.deleteMeeting(m.user_id, m.id);
      deleted++;
    }
    if (batch.length < 100) break;
  }
  await deps.store.purgeTokens(now);
  // The usage ledger has no content, only minutes; it is kept 13 months for the yearly view.
  await deps.store.purgeUsage(monthOf(now - 396 * DAY));
  const tdeps: TranscriptionDeps = {
    store: deps.store,
    files: deps.files,
    vault: deps.vault,
    hosted: deps.hosted,
    transcribers: deps.transcribers,
    now: deps.now,
    origin: deps.config.origin,
    providerAudio: deps.config.providerAudio,
    convert: deps.config.convert,
  };
  for (const m of await deps.store.meetingsInStatus("transcribing")) await refreshJob(tdeps, m);
  return { deleted };
}

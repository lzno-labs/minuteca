// The core's Node server, shared by the command line (node.ts) and the desktop app's local mode
// (docs/adr/0009-desktop-local-mode.md). Nothing here reads process.env or the module's own path.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { Readable } from "node:stream";
import { createApp, maintenance, type Deps } from "./app.ts";
import { appConfig, mailFrom, type EnvVars } from "./config.ts";
import { diskFiles } from "./files/disk.ts";
import { hostedKeys } from "./hosted.ts";
import { KeyVault } from "./keys.ts";
import { memoryLimiter } from "./limits.ts";
import { migrate, openSqlite } from "./storage/sqlite.ts";
import { Store } from "./storage/store.ts";
import { transcribers } from "./transcriber/index.ts";
import { llmAdapters } from "./llm/index.ts";
import { sha256Hex, TOKEN_RE } from "./crypto.ts";

const IP_HEADER = "x-minuteca-client-ip";
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** Files of the built web app in a folder; any other path gets index.html (single page app). */
export function serveDir(dist: string) {
  return async (req: Request): Promise<Response> => {
    let rel = normalize(decodeURIComponent(new URL(req.url).pathname)).replace(/^([/\\])+/, "");
    if (rel.includes("..")) return new Response("", { status: 400 });
    if (!rel || !extname(rel)) rel = "index.html";
    try {
      const body = await readFile(join(dist, rel));
      const immutable = rel.startsWith("assets/");
      return new Response(body, {
        headers: {
          "Content-Type": TYPES[extname(rel)] ?? "application/octet-stream",
          "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
        },
      });
    } catch {
      if (extname(rel) && rel !== "index.html") return new Response("", { status: 404 });
      return new Response("Build the web app first: npm run build", { status: 404 });
    }
  };
}

function toRequest(req: IncomingMessage, origin: string, trustProxy: boolean): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && k !== IP_HEADER) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  // The client IP for rate limits is set here, never taken from what the client sent.
  const forwarded = trustProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0]!.trim() : "";
  headers.set(IP_HEADER, forwarded || req.socket.remoteAddress || "unknown");
  const method = req.method ?? "GET";
  const hasBody = !["GET", "HEAD"].includes(method);
  return new Request(new URL(req.url ?? "/", origin), {
    method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream<Uint8Array>) : undefined,
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
}

async function send(res: ServerResponse, r: Response, head: boolean) {
  const headers: Record<string, string | string[]> = {};
  r.headers.forEach((v, k) => {
    if (k !== "set-cookie") headers[k] = v;
  });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;
  res.writeHead(r.status, headers);
  if (head || !r.body) {
    res.end();
    return;
  }
  Readable.fromWeb(r.body as import("node:stream/web").ReadableStream).pipe(res);
}

export interface ServeOptions {
  env: EnvVars;
  port: number;
  host: string;
  dbPath: string;
  filesDir: string;
  distDir: string;
  /** Where the SQL migrations are (the desktop app ships its own copy). */
  migrationsDir?: string;
  /** The key vault; null means nobody can save a provider key. */
  vault: KeyVault | null;
  log?: (line: string) => void;
}

export interface Running {
  deps: Deps;
  server: Server;
  close(): Promise<void>;
}

/** Opens the database (migrating it), builds the app and listens. Rejects if the port is taken. */
export async function serve(o: ServeOptions): Promise<Running> {
  const log = o.log ?? ((line: string) => console.log(line));
  const config = appConfig(o.env, `http://localhost:${o.port}`);
  const db = openSqlite(o.dbPath);
  const applied = await migrate(db, o.migrationsDir);
  if (applied.length) log(`minuteca: applied migrations ${applied.join(", ")}`);
  const deps: Deps = {
    store: new Store(db),
    files: diskFiles(o.filesDir),
    mail: mailFrom(o.env, "console"),
    vault: o.vault,
    hosted: hostedKeys(o.env),
    transcribers: transcribers(),
    llm: llmAdapters(o.env),
    limits: { login: memoryLimiter(5, 60), token: memoryLimiter(20, 60), llm: memoryLimiter(10, 60) },
    config,
    now: Date.now,
    clientIp: (req) => req.headers.get(IP_HEADER) ?? "unknown",
    assets: serveDir(o.distDir),
  };
  const app = createApp(deps);
  const trustProxy = o.env.TRUST_PROXY === "1";
  const server = createServer(async (req, res) => {
    try {
      await send(res, await app.fetch(toRequest(req, config.origin, trustProxy)), req.method === "HEAD");
    } catch (err) {
      console.error("server", (err as Error).message);
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
      res.end();
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(o.port, o.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (e) {
    // The desktop app tries the next port; this database handle must not stay open.
    db.close?.();
    throw e;
  }
  // Retention, expired sign-in links and stuck jobs: at start and then every 10 minutes.
  const tick = () =>
    maintenance(deps)
      .then(({ deleted }) => deleted && log(`minuteca: deleted ${deleted} expired meeting(s)`))
      .catch((e) => console.error("maintenance", (e as Error).message));
  void tick();
  const timer = setInterval(tick, 10 * 60_000);
  timer.unref();
  return {
    deps,
    server,
    close: () =>
      new Promise((resolve) => {
        clearInterval(timer);
        server.close(() => {
          db.close?.();
          resolve();
        });
        server.closeAllConnections?.();
      }),
  };
}

/** The one person of the desktop app's local mode; never a real address, never sent anywhere. */
export const LOCAL_EMAIL = "local@minuteca.invalid";

/**
 * Makes sure the local person exists and that `token` opens a session for them that never ends
 * (docs/adr/0009-desktop-local-mode.md). The app keeps the token with the OS's encryption.
 */
export async function ensureLocalPerson(store: Store, token: string, now: number): Promise<void> {
  // The server reads only tokens of this shape; any other would never open the session.
  if (!TOKEN_RE.test(token)) throw new Error("the local token must be 64 hex characters");
  const hash = await sha256Hex(token);
  const person = (await store.userByEmail(LOCAL_EMAIL)) ?? (await store.saveUser(LOCAL_EMAIL, "admin", null, now));
  if ((await store.sessionUser(hash, now))?.id === person.id) return;
  await store.addSession(hash, person.id, "app", now, Number.MAX_SAFE_INTEGER);
}

/** Points the local language model (Ollama, LM Studio) at another address, or turns it off, live. */
export function setLocalLlm(deps: Deps, url: string, model: string): void {
  const next = llmAdapters({ MINUTECA_LLM_LOCAL_URL: url || undefined, MINUTECA_LLM_LOCAL_MODEL: model || undefined }).local;
  if (next) deps.llm.local = next;
  else delete deps.llm.local;
}

/** Days meetings are kept (0: until the person deletes them), for new and existing meetings. */
export async function setRetentionDays(deps: Deps, days: number): Promise<void> {
  deps.config.retentionDays = days;
  await deps.store.setRetention(days);
}

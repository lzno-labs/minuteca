// minuteca for Mac and Windows (docs/adr/0005, docs/design/desktop-app.md): a window that shows
// minuteca, plus transcription on this computer. In local mode (docs/adr/0009) the core's own server
// runs here, on 127.0.0.1, with everything in this computer's user folder; in cloud mode the window
// shows the person's minuteca server. The window never gets Node; the main process holds the token
// and adds it only to requests to that server.
import { app, BrowserWindow, dialog, ipcMain, Menu, net, powerSaveBlocker, safeStorage, session, shell, systemPreferences, utilityProcess, type IpcMainInvokeEvent, type UtilityProcess } from "electron";
import { autoUpdater } from "electron-updater";
import en from "../../locales/en.json" with { type: "json" };
import es from "../../locales/es.json" with { type: "json" };
import { constants, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { availableParallelism, cpus, totalmem } from "node:os";
import { CREDITS, speechModel } from "../engine/models.ts";
import { catalog } from "../engine/recommend.ts";
import { TOKEN_RE } from "../../src/server/crypto.ts";
import { KeyVault } from "../../src/server/keys.ts";
import { ensureLocalPerson, serve, setLocalLlm, setRetentionDays, type Running } from "../../src/server/serve.ts";
import {
  accessToken,
  bundleOf,
  challengeOf,
  type CloudAccount,
  DEFAULT_LOCAL_OPTIONS,
  DEFAULT_SERVER,
  errorCode,
  externalAllowed,
  type FeedFile,
  importBody,
  isMeetingId,
  linkInArgs,
  type LocalMeeting,
  localEnv,
  localOptions,
  type LocalOptions,
  macArchive,
  type Mode,
  newVerifier,
  pickMode,
  portsToTry,
  releaseFileUrl,
  replaceable,
  sameOrigin,
  serverOrigin,
  SWAP_SCRIPT,
  uploadPlan,
} from "./core.ts";

/** Set by build.mjs: true only for Mac builds with a Developer ID signature, which macOS lets update themselves. */
declare const __MAC_SIGNED__: boolean;

interface Config {
  /** Another minuteca server for the cloud mode (a person's own). */
  server?: string;
  mode?: Mode;
  /** The local server's last port, so the page keeps its origin (and its storage) between launches. */
  localPort?: number;
  local?: Partial<LocalOptions>;
}

const CONFIG_FILE = () => join(app.getPath("userData"), "config.json");
const SESSION_FILE = () => join(app.getPath("userData"), "session.json");
const LOCAL_DIR = () => join(app.getPath("userData"), "local");
const PENDING_MINUTES = 30;

function readConfig(): Config {
  try {
    return JSON.parse(readFileSync(CONFIG_FILE(), "utf8"));
  } catch {
    return {};
  }
}

function writeConfig(patch: Partial<Config>) {
  writeFileSync(CONFIG_FILE(), JSON.stringify({ ...readConfig(), ...patch }, null, 2));
}

const config = readConfig();
/** The cloud server: minuteca.lzno.app, or the person's own. Downloads and the cloud mode use it. */
const CLOUD = serverOrigin(process.env.MINUTECA_SERVER) ?? serverOrigin(config.server) ?? DEFAULT_SERVER;
// Without a saved choice: the cloud for an app already signed in there (or pointed at a server), else this computer.
const MODE: Mode = pickMode(process.env.MINUTECA_MODE ?? config.mode, existsSync(SESSION_FILE()) || Boolean(process.env.MINUTECA_SERVER || config.server));
/** What the window shows: the cloud server, or the local one once it listens. */
let ORIGIN = CLOUD;

/* ---------- local mode: the core's server on this computer (docs/adr/0009) ---------- */

interface LocalSecrets {
  /** Opens the local person's session; only this process sends it. */
  token: string;
  /** Encrypts the provider keys the person saves in the local database. */
  vaultKey: string;
}

let local: { running: Running; port: number; secrets: LocalSecrets; options: LocalOptions } | null = null;

/**
 * The local token and vault key, encrypted by the OS (Keychain, DPAPI, the Linux keyring) when it can,
 * else in a file only this user reads, like the database next to it. A file that no longer opens is
 * kept aside, never overwritten: keys saved with it need to be entered again.
 */
function localSecrets(dir: string): LocalSecrets {
  const file = join(dir, "secrets.json");
  if (existsSync(file)) {
    try {
      const s = JSON.parse(readFileSync(file, "utf8")) as { enc?: string; plain?: string };
      const v = JSON.parse(s.enc ? safeStorage.decryptString(Buffer.from(s.enc, "base64")) : String(s.plain)) as Partial<LocalSecrets>;
      if (typeof v.token === "string" && TOKEN_RE.test(v.token) && typeof v.vaultKey === "string") return { token: v.token, vaultKey: v.vaultKey };
    } catch (e) {
      console.error("local secrets", (e as Error).message);
    }
    renameSync(file, join(dir, `secrets-unreadable-${Date.now()}.json`));
  }
  // Same shape as every minuteca session token (64 hex characters).
  const fresh: LocalSecrets = { token: randomBytes(32).toString("hex"), vaultKey: randomBytes(32).toString("base64") };
  const text = JSON.stringify(fresh);
  const stored = safeStorage.isEncryptionAvailable() ? { enc: safeStorage.encryptString(text).toString("base64") } : { plain: text };
  writeFileSync(file, JSON.stringify(stored), { mode: 0o600 });
  return fresh;
}

/** Starts the core's server on the first free port of the app's few, with the person's options. */
async function startLocal(): Promise<void> {
  const dir = LOCAL_DIR();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const secrets = localSecrets(dir);
  const options = localOptions(config.local) ?? DEFAULT_LOCAL_OPTIONS;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  for (const port of portsToTry(config.localPort)) {
    try {
      const running = await serve({
        env: localEnv(port, options, timeZone, app.getVersion()),
        port,
        host: "127.0.0.1",
        dbPath: join(dir, "minuteca.sqlite"),
        filesDir: join(dir, "files"),
        // build.mjs copies the web app and the migrations next to main.cjs.
        distDir: join(__dirname, "web"),
        migrationsDir: join(__dirname, "migrations"),
        vault: KeyVault.fromEnv(secrets.vaultKey),
        log: (line) => console.log(line),
      });
      await ensureLocalPerson(running.deps.store, secrets.token, Date.now());
      local = { running, port, secrets, options };
      ORIGIN = `http://127.0.0.1:${port}`;
      if (config.localPort !== port) writeConfig({ localPort: port });
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
    }
  }
  throw new Error("no free port between 47615 and 47635");
}

/** Starts the app again in the other mode (or with an update staged, as the new version). */
function relaunch() {
  if (staged) return swapAndQuit(true);
  app.relaunch();
  app.quit();
}

/* ---------- cloud session token: encrypted by the OS (Keychain, DPAPI) when it can ---------- */

// The cloud account's session. In cloud mode the window uses it; in local mode only this process
// does, to send the meetings the person chooses to their account (phase 2 of docs/adr/0009).
let cloudToken: string | null = null;
let pending: { verifier: string; expires: number } | null = null;

/** The token the window's requests carry: the local server's, or the cloud account's. */
const windowToken = () => (MODE === "local" ? (local?.secrets.token ?? null) : cloudToken);

function loadToken() {
  try {
    const s = JSON.parse(readFileSync(SESSION_FILE(), "utf8")) as { enc: string; origin: string; expiresAt: string };
    if (s.origin !== CLOUD || Date.parse(s.expiresAt) < Date.now()) return;
    cloudToken = safeStorage.decryptString(Buffer.from(s.enc, "base64"));
  } catch {
    cloudToken = null;
  }
}

function saveToken(value: string, expiresAt: string) {
  cloudToken = value;
  if (!safeStorage.isEncryptionAvailable()) return; // kept in memory only
  writeFileSync(SESSION_FILE(), JSON.stringify({ enc: safeStorage.encryptString(value).toString("base64"), origin: CLOUD, expiresAt }), { mode: 0o600 });
}

function dropToken() {
  cloudToken = null;
  rmSync(SESSION_FILE(), { force: true });
}

// Chromium's network stack: the system's proxies and certificates, like the window.
const request = (origin: string, bearer: string | null, path: string, init: RequestInit = {}) =>
  net.fetch(`${origin}/api${path}`, {
    ...init,
    headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), "Accept-Language": app.getLocale(), ...init.headers },
  });
/** The server the window shows. */
const api = (path: string, init: RequestInit = {}) => request(ORIGIN, windowToken(), path, init);
/** The cloud account, from either mode. */
const cloudApi = (path: string, init: RequestInit = {}) => request(CLOUD, cloudToken, path, init);

/* ---------- window ---------- */

let win: BrowserWindow | null = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 380,
    minHeight: 500,
    title: "minuteca",
    autoHideMenuBar: true,
    backgroundColor: "#f8fafc",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (sameOrigin(url, ORIGIN)) return;
    e.preventDefault();
    if (externalAllowed(url)) void shell.openExternal(url);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (externalAllowed(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.on("closed", () => (win = null));
  void win.loadURL(ORIGIN);
}

/** Only the minuteca page may use the bridge. */
const fromServer = (e: IpcMainInvokeEvent | Electron.IpcMainEvent) => Boolean(e.senderFrame && sameOrigin(e.senderFrame.url, ORIGIN));

/* ---------- sign-in: the app's own secret, the link comes back as minuteca://acceso (ADR 0003) ---------- */

ipcMain.handle("desktop:requestLink", async (e, email: unknown) => {
  if (!fromServer(e)) return { error: "generic" };
  const verifier = newVerifier();
  pending = { verifier, expires: Date.now() + PENDING_MINUTES * 60_000 };
  try {
    // In local mode too: the cloud account is where chosen meetings go.
    const r = await cloudApi("/auth/link", { method: "POST", body: JSON.stringify({ email: String(email), client: "app", challenge: challengeOf(verifier), device: "desktop" }) });
    if (!r.ok) return { error: errorCode(((await r.json().catch(() => ({}))) as { error?: string }).error) };
    return { value: true };
  } catch {
    return { error: "network" };
  }
});

async function openLink(url: string | null) {
  const t = accessToken(url);
  if (!t) return;
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
  if (!pending || pending.expires < Date.now()) return;
  try {
    const r = await cloudApi("/auth/app-token", { method: "POST", body: JSON.stringify({ token: t, verifier: pending.verifier }) });
    if (!r.ok) return;
    finishSignIn((await r.json()) as { token: string; expiresAt: string });
  } catch {
    // The page still shows the sign-in screen; asking for another link works.
  }
}

function finishSignIn(s: { token: string; expiresAt: string }) {
  pending = null;
  saveToken(s.token, s.expiresAt);
  // Cloud mode shows the account; local mode stays put and tells Settings the account is connected.
  if (MODE === "cloud") win?.loadURL(ORIGIN);
  else win?.webContents.send("desktop:cloud");
}

/** The code in the same email, for when it was read on another device (ADR 0010). */
ipcMain.handle("desktop:signInWithCode", async (e, email: unknown, code: unknown) => {
  if (!fromServer(e)) return { error: "generic" };
  if (!pending || pending.expires < Date.now()) return { error: "code_invalid" };
  try {
    const r = await cloudApi("/auth/code", { method: "POST", body: JSON.stringify({ email: String(email), code: String(code), client: "app", verifier: pending.verifier }) });
    if (!r.ok) return { error: errorCode(((await r.json().catch(() => ({}))) as { error?: string }).error) };
    finishSignIn((await r.json()) as { token: string; expiresAt: string });
    return { value: true };
  } catch {
    return { error: "network" };
  }
});

/* ---------- transcription on this computer ---------- */

let job: { worker: UtilityProcess; cancelled: boolean } | null = null;
let decoder: BrowserWindow | null = null;
let decodeId = 0;

function decode(bytes: Uint8Array): Promise<Int16Array> {
  if (!decoder || decoder.isDestroyed()) {
    decoder = new BrowserWindow({ show: false, webPreferences: { preload: join(__dirname, "decode-preload.cjs"), contextIsolation: true, sandbox: true } });
    void decoder.loadFile(join(__dirname, "decode.html"));
  }
  const id = ++decodeId;
  const d = decoder;
  return new Promise((resolve, reject) => {
    const onDone = (_e: Electron.IpcMainEvent, r: { id: number; samples?: Int16Array; error?: string }) => {
      if (r.id !== id) return;
      ipcMain.removeListener("decoded", onDone);
      if (r.samples) resolve(r.samples);
      else reject(Object.assign(new Error(r.error ?? "decode"), { code: "decode_failed" }));
    };
    ipcMain.on("decoded", onDone);
    const send = () => d.webContents.send("decode", { id, bytes });
    if (d.webContents.isLoading()) d.webContents.once("did-finish-load", send);
    else send();
  });
}

/** Runs one request to the engine process and relays its progress. */
function ask(worker: UtilityProcess, message: unknown, progress: (p: unknown) => void): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const onMessage = (m: { type: string; value?: unknown; code?: string; detail?: string }) => {
      if (m.type === "progress") return progress(m);
      worker.off("message", onMessage);
      worker.off("exit", onExit);
      if (m.type === "done") resolve(m.value);
      else reject(Object.assign(new Error(m.detail ?? m.code ?? "engine"), { code: m.code ?? "engine_failed" }));
    };
    const onExit = () => {
      worker.off("message", onMessage);
      reject(Object.assign(new Error("engine exited"), { code: job?.cancelled ? "cancelled" : "engine_failed" }));
    };
    worker.on("message", onMessage);
    worker.once("exit", onExit);
    worker.postMessage(message);
  });
}

const forkEngine = () => utilityProcess.fork(join(__dirname, "engine-worker.cjs"), [], { serviceName: "minuteca-engine" });

/** This computer and the local speech models (ADR 0007): what fits, what is here, what we recommend. */
ipcMain.handle("desktop:models", async (e) => {
  if (!fromServer(e)) return { error: "generic" };
  const specs = { memoryGb: Math.round((totalmem() / 2 ** 30) * 10) / 10, cores: availableParallelism() };
  const worker = forkEngine();
  try {
    const downloaded = (await ask(worker, { type: "downloaded" }, () => {})) as string[];
    return { value: { specs: { ...specs, cpu: cpus()[0]?.model?.trim() ?? "" }, models: catalog(specs, downloaded), credits: CREDITS, busy: Boolean(job) } };
  } catch {
    return { error: "engine_failed" };
  } finally {
    worker.kill();
  }
});

/** Downloads (or deletes) one speech model; one engine job at a time, cancelled like a transcription. */
ipcMain.handle("desktop:model", async (e, action: unknown, id: unknown) => {
  if (!fromServer(e)) return { error: "generic" };
  if (!speechModel(id) || (action !== "download" && action !== "delete")) return { error: "not_found" };
  if (job) return { error: "not_ready" };
  const progress = (p: unknown) => e.sender.isDestroyed() || e.sender.send("desktop:progress", p);
  const worker = forkEngine();
  job = { worker, cancelled: false };
  try {
    await ask(worker, { type: action === "download" ? "models" : "delete", model: id }, progress);
    return { value: true };
  } catch (err) {
    if (job?.cancelled) return { error: "cancelled" };
    return { error: errorCode((err as { code?: string }).code) };
  } finally {
    worker.kill();
    job = null;
  }
});

ipcMain.handle("desktop:transcribe", async (e, meetingId: unknown, options: unknown) => {
  if (!fromServer(e)) return { error: "generic" };
  if (!isMeetingId(meetingId)) return { error: "not_found" };
  if (job) return { error: "not_ready" };
  if (!windowToken()) return { error: "signed_out" };
  // The model the person chose in Settings; the engine accepts only ids from its catalog.
  const model = speechModel((options as { model?: unknown } | undefined)?.model)?.id;
  // The audio's language, for Whisper; the engine keeps only a two letter code.
  const language = (options as { language?: unknown } | undefined)?.language;
  const progress = (p: unknown) => e.sender.isDestroyed() || e.sender.send("desktop:progress", p);
  const worker = forkEngine();
  job = { worker, cancelled: false };
  const awake = powerSaveBlocker.start("prevent-app-suspension");
  try {
    progress({ step: "models" });
    await ask(worker, { type: "models", model }, progress);
    progress({ step: "audio" });
    const audio = await api(`/meetings/${meetingId}/audio`);
    if (audio.status === 401) return { error: "signed_out" };
    if (!audio.ok) return { error: audio.status === 404 ? "not_found" : "network" };
    const bytes = new Uint8Array(await audio.arrayBuffer());
    if (job.cancelled) return { error: "cancelled" };
    progress({ step: "decode" });
    const samples = await decode(bytes);
    if (job.cancelled) return { error: "cancelled" };
    progress({ step: "voices" });
    const transcript = await ask(worker, { type: "transcribe", samples, model, language: typeof language === "string" ? language : "" }, progress);
    progress({ step: "save" });
    const saved = await api(`/meetings/${meetingId}/transcript/local`, { method: "PUT", body: JSON.stringify({ transcript }) });
    if (!saved.ok) return { error: errorCode(((await saved.json().catch(() => ({}))) as { error?: string }).error) };
    return { value: true };
  } catch (err) {
    if (job?.cancelled) return { error: "cancelled" };
    const code = (err as { code?: string }).code;
    console.error("local transcription", code, (err as Error).message);
    return { error: code ? errorCode(code) : "network" };
  } finally {
    powerSaveBlocker.stop(awake);
    worker.kill();
    job = null;
    if (promptAfterJob) {
      promptAfterJob = false;
      void offer();
    }
  }
});

ipcMain.on("desktop:cancel", (e) => {
  if (!fromServer(e) || !job) return;
  job.cancelled = true;
  job.worker.kill();
});

/* ---------- updates: GitHub releases of the open core (ADR 0005), set by electron-builder.yml ---------- */

type UpdateState = { status: "dev" | "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "error"; version?: string };
let update: UpdateState = { status: app.isPackaged ? "idle" : "dev" };
// macOS's updater (Squirrel) only installs apps with a Developer ID signature. Until ours has one, the
// Mac app downloads the release's ZIP itself, checks it and swaps itself on restart (docs/adr/0008).
const canInstall = process.platform !== "darwin" || __MAC_SIGNED__;
const selfUpdate = process.platform === "darwin" && !__MAC_SIGNED__;
let staged: { bundle: string; next: string; work: string } | null = null;
let swapping = false;
let prompted = "";
let promptAfterJob = false;

// Spanish, the app's main language, unless the computer asks for English; texts live with the web's.
const words = () => (app.getLocale().toLowerCase().startsWith("en") ? en : es).desktopApp;
const fill = (text: string, version = "") => text.replace("{version}", version);

function setUpdate(next: UpdateState) {
  update = next;
  if (win && !win.isDestroyed()) win.webContents.send("desktop:update", update);
}

async function offer() {
  if (!update.version || prompted === update.version || !win) return;
  if (job) {
    promptAfterJob = true;
    return;
  }
  prompted = update.version;
  const w = words();
  if (update.status === "ready") {
    const r = await dialog.showMessageBox(win, { type: "info", message: fill(w.readyDialog, update.version), buttons: [w.restart, w.later], defaultId: 0, cancelId: 1 });
    if (r.response === 0) installNow();
  } else if (update.status === "available") {
    const r = await dialog.showMessageBox(win, { type: "info", message: fill(w.availableDialog, update.version), buttons: [w.download, w.later], defaultId: 0, cancelId: 1 });
    if (r.response === 0) void shell.openExternal(`${CLOUD}/descargar`);
  }
}

function installNow() {
  if (canInstall) autoUpdater.quitAndInstall();
  else if (staged) swapAndQuit(true);
}

const run = promisify(execFile);

/**
 * Downloads this Mac's archive of a new version next to the app (same disk, so the swap is a rename),
 * checks its SHA-512 against latest-mac.yml and the app's own signature, and keeps it ready for the
 * restart. False when the app cannot replace itself where it is: then the person gets the download link.
 */
async function stageMacUpdate(version: string, files: readonly FeedFile[] | undefined): Promise<boolean> {
  const bundle = bundleOf(process.execPath);
  const file = macArchive(files, process.arch);
  const url = file && releaseFileUrl(version, file.url);
  if (!bundle || !replaceable(bundle) || !file || !url) return false;
  try {
    await access(dirname(bundle), constants.W_OK);
    await access(bundle, constants.W_OK);
  } catch {
    return false;
  }
  setUpdate({ status: "downloading", version });
  const work = await mkdtemp(join(dirname(bundle), ".minuteca-update-"));
  try {
    const res = await net.fetch(url);
    if (!res.ok || !res.body) throw new Error(`download HTTP ${res.status}`);
    const zip = join(work, file.url);
    const hash = createHash("sha512");
    const count = new Transform({ transform: (chunk, _enc, done) => (hash.update(chunk), done(null, chunk)) });
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), count, createWriteStream(zip));
    if (hash.digest("base64") !== file.sha512) throw new Error("the download does not match latest-mac.yml");
    await run("/usr/bin/ditto", ["-x", "-k", zip, work]);
    await rm(zip);
    const next = join(work, "minuteca.app");
    await run("/usr/bin/codesign", ["--verify", "--deep", next]);
    staged = { bundle, next, work };
    return true;
  } catch (err) {
    await rm(work, { recursive: true, force: true });
    throw err;
  }
}

/** Hands the swap to a small script that waits for this process to end. */
function swapAndQuit(reopen: boolean) {
  if (!staged || swapping) return;
  swapping = true;
  spawn("/bin/sh", ["-c", SWAP_SCRIPT], {
    detached: true,
    stdio: "ignore",
    env: { PATH: "/usr/bin:/bin", PID: String(process.pid), APP: staged.bundle, NEXT: staged.next, WORK: staged.work, REOPEN: reopen ? "1" : "0" },
  }).unref();
  if (reopen) app.quit();
}

async function checkUpdates(): Promise<UpdateState> {
  if (!app.isPackaged) return update;
  const result = await autoUpdater.checkForUpdates().catch(() => {
    setUpdate({ status: "error" });
    return undefined;
  });
  // null: this kind of build cannot update itself (for example a Linux folder build).
  if (result === null) setUpdate({ status: "dev" });
  return update;
}

/** Leftovers of an update staged but never swapped in (the computer turned off, the app was killed). */
async function cleanStagedLeftovers() {
  const bundle = bundleOf(process.execPath);
  if (!selfUpdate || !bundle) return;
  const dir = dirname(bundle);
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (name.startsWith(".minuteca-update-")) await rm(join(dir, name), { recursive: true, force: true }).catch(() => {});
  }
}

function setupUpdates() {
  if (!app.isPackaged) return;
  void cleanStagedLeftovers();
  autoUpdater.autoDownload = canInstall;
  autoUpdater.autoInstallOnAppQuit = canInstall;
  autoUpdater.on("checking-for-update", () => setUpdate({ status: "checking" }));
  autoUpdater.on("update-not-available", () => setUpdate({ status: "current", version: app.getVersion() }));
  autoUpdater.on("update-available", (i) => {
    if (canInstall) return setUpdate({ status: "downloading", version: i.version });
    if (selfUpdate && staged === null && update.status !== "downloading") {
      stageMacUpdate(i.version, i.files as FeedFile[])
        .then((ok) => setUpdate({ status: ok ? "ready" : "available", version: i.version }))
        .catch((e) => {
          console.error("mac update", (e as Error).message);
          setUpdate({ status: "available", version: i.version });
        })
        .finally(() => void offer());
      return;
    }
    if (!staged) setUpdate({ status: "available", version: i.version });
    void offer();
  });
  autoUpdater.on("update-downloaded", (i) => {
    setUpdate({ status: "ready", version: i.version });
    void offer();
  });
  autoUpdater.on("error", (e) => {
    console.error("update", e.message);
    setUpdate({ status: "error" });
  });
  setTimeout(() => void checkUpdates(), 15_000);
  setInterval(() => void checkUpdates(), 6 * 60 * 60_000);
}

ipcMain.handle("desktop:info", (e) => (fromServer(e) ? { value: { version: app.getVersion(), update } } : { error: "generic" }));
ipcMain.handle("desktop:checkUpdates", async (e) => (fromServer(e) ? { value: await checkUpdates() } : { error: "generic" }));
ipcMain.handle("desktop:installUpdate", (e) => {
  if (!fromServer(e)) return { error: "generic" };
  if (update.status === "ready") installNow();
  else if (update.status === "available") void shell.openExternal(`${CLOUD}/descargar`);
  return { value: true };
});

/* ---------- where meetings live: this computer or the cloud account (docs/adr/0009) ---------- */

ipcMain.handle("desktop:mode", (e) => (fromServer(e) ? { value: { mode: MODE, cloud: CLOUD, local: local?.options ?? null } } : { error: "generic" }));

ipcMain.handle("desktop:setMode", (e, next: unknown) => {
  if (!fromServer(e) || (next !== "local" && next !== "cloud")) return { error: "generic" };
  if (job) return { error: "not_ready" };
  writeConfig({ mode: next });
  if (next !== MODE) setTimeout(relaunch, 100);
  return { value: true };
});

/** The local language model and the 30 day option; both apply at once, without restarting. */
ipcMain.handle("desktop:setLocalOptions", async (e, input: unknown) => {
  if (!fromServer(e) || !local) return { error: "generic" };
  const o = localOptions(input);
  if (!o) return { error: "invalid_setting" };
  writeConfig({ local: o });
  setLocalLlm(local.running.deps, o.llmUrl, o.llmModel);
  if (o.deleteAfterDays !== local.options.deleteAfterDays) await setRetentionDays(local.running.deps, o.deleteAfterDays);
  local.options = o;
  return { value: o };
});

/* ---------- phase 2: chosen local meetings go to the cloud account (docs/design/desktop-local-mode.md) ---------- */

const failure = (code: string) => Object.assign(new Error(code), { code });
const errorOf = async (r: Response) => errorCode(((await r.json().catch(() => ({}))) as { error?: string }).error);

/** The connected cloud account, or null; a session the cloud no longer accepts is forgotten. */
async function cloudAccount(): Promise<CloudAccount | null> {
  if (!cloudToken) return null;
  const r = await cloudApi("/me");
  if (r.status === 401) {
    dropToken();
    return null;
  }
  if (!r.ok) throw failure("network");
  const me = (await r.json()) as CloudAccount;
  return { email: me.email, maxAudioBytes: me.maxAudioBytes, deleteAudio: Boolean(me.deleteAudio), retentionDays: me.retentionDays };
}

/** Copies one local meeting to the account: the meeting, its audio, then its transcript, names and minutes. */
async function uploadMeeting(id: string) {
  const account = await cloudAccount();
  if (!account) throw failure("signed_out");
  const lr = await api(`/meetings/${id}`);
  if (!lr.ok) throw failure(lr.status === 404 ? "not_found" : "network");
  const m = (await lr.json()) as LocalMeeting;
  const created = await cloudApi("/meetings", { method: "POST", body: JSON.stringify({ id, title: m.title, date: m.date, source: m.source, duration: m.duration }) });
  if (!created.ok) throw failure(await errorOf(created));
  const plan = uploadPlan(m, account, (await created.json()) as { status: string; hasAudio: boolean });
  if (typeof plan === "string") throw failure(plan);
  if (plan.audio === "send") {
    const audio = await api(`/meetings/${id}/audio`);
    if (!audio.ok) throw failure("network");
    const bytes = new Uint8Array(await audio.arrayBuffer());
    const type = m.audioType || audio.headers.get("Content-Type") || "audio/webm";
    const up = await cloudApi(`/meetings/${id}/audio`, { method: "PUT", body: bytes, headers: { "Content-Type": type, "X-Audio-Duration": String(m.duration || 0) } });
    if (!up.ok) throw failure(await errorOf(up));
  }
  if (plan.texts) {
    const r = await cloudApi(`/meetings/${id}/import`, { method: "PUT", body: JSON.stringify(importBody(m)) });
    if (!r.ok) throw failure(await errorOf(r));
  }
  return { audio: plan.audio, texts: plan.texts, retentionDays: account.retentionDays, cloud: CLOUD };
}

ipcMain.handle("desktop:cloudAccount", async (e) => {
  if (!fromServer(e)) return { error: "generic" };
  try {
    const a = await cloudAccount();
    return { value: a && { email: a.email, retentionDays: a.retentionDays, cloud: CLOUD } };
  } catch {
    return { error: "network" };
  }
});

ipcMain.handle("desktop:disconnectCloud", async (e) => {
  if (!fromServer(e) || MODE !== "local") return { error: "generic" };
  await cloudApi("/auth/logout", { method: "POST" }).catch(() => {});
  dropToken();
  return { value: true };
});

let uploading = false;
ipcMain.handle("desktop:upload", async (e, meetingId: unknown) => {
  if (!fromServer(e) || MODE !== "local") return { error: "generic" };
  if (!isMeetingId(meetingId)) return { error: "not_found" };
  if (uploading) return { error: "not_ready" };
  uploading = true;
  try {
    return { value: await uploadMeeting(meetingId) };
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (!code) console.error("upload", (err as Error).message);
    return { error: code ? errorCode(code) : "network" };
  } finally {
    uploading = false;
  }
});

/* ---------- app lifecycle ---------- */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // macOS sends links to the running app; Windows starts a second instance with the link.
  app.on("open-url", (e, url) => {
    e.preventDefault();
    if (app.isReady()) void openLink(url);
    else app.once("ready", () => void openLink(url));
  });
  app.on("second-instance", (_e, argv) => void openLink(linkInArgs(argv)));
  if (process.defaultApp && process.argv[1]) app.setAsDefaultProtocolClient("minuteca", process.execPath, [process.argv[1]]);
  else app.setAsDefaultProtocolClient("minuteca");

  app.whenReady().then(async () => {
    // The mode stays as first chosen: connecting the cloud account later, to send meetings to it,
    // must not turn a local app into a cloud one at the next launch.
    if (!process.env.MINUTECA_MODE && config.mode !== MODE) writeConfig({ mode: MODE });
    // The cloud session too in local mode: it sends chosen meetings to the account.
    loadToken();
    if (MODE === "local") {
      try {
        await startLocal();
      } catch (e) {
        console.error("local server", (e as Error).message);
        const w = words();
        const r = await dialog.showMessageBox({ type: "error", message: w.localFailed, detail: (e as Error).message, buttons: [w.useCloud, w.quit], defaultId: 0, cancelId: 1 });
        if (r.response === 0) {
          writeConfig({ mode: "cloud" });
          relaunch();
        } else app.quit();
        return;
      }
    }
    const ses = session.defaultSession;
    // The page never sees the token: it is added to requests to the server only.
    ses.webRequest.onBeforeSendHeaders({ urls: [`${ORIGIN}/*`] }, (details, done) => {
      const bearer = windowToken();
      if (bearer && sameOrigin(details.url, ORIGIN)) details.requestHeaders.Authorization = `Bearer ${bearer}`;
      done({ requestHeaders: details.requestHeaders });
    });
    if (MODE === "cloud") {
      ses.webRequest.onCompleted({ urls: [`${ORIGIN}/api/auth/logout`, `${ORIGIN}/api/me`] }, (d) => {
        if (d.url.endsWith("/api/auth/logout") || d.statusCode === 401) dropToken();
      });
    }
    // The microphone, for recording from the web, and nothing else.
    ses.setPermissionRequestHandler((_wc, permission, done, details) => {
      const audioOnly = (details as { mediaTypes?: string[] }).mediaTypes?.every((t) => t === "audio") !== false;
      const ok = permission === "media" && audioOnly && sameOrigin(details.requestingUrl, ORIGIN);
      if (ok && process.platform === "darwin") void systemPreferences.askForMediaAccess("microphone").then(done);
      else done(ok);
    });
    ses.setPermissionCheckHandler((_wc, permission, origin) => permission === "media" && sameOrigin(origin, ORIGIN));
    // "Micrófono + Audio del sistema": the page asks for a screen with audio (getDisplayMedia). The
    // answer is the computer's sound (loopback: Windows, and macOS 14.2+ through Core Audio since
    // Electron 39, which needs NSAudioCaptureUsageDescription) and, as the video the API requires,
    // this window itself, which the page drops at once. Nothing else on the screen is captured, so
    // macOS asks only for "System audio recording", not for screen recording.
    ses.setDisplayMediaRequestHandler((request, callback) => {
      const ok = request.audioRequested && request.frame !== null && sameOrigin(request.securityOrigin, ORIGIN);
      callback(ok ? { video: request.frame!, audio: "loopback" } : null);
    });
    if (process.platform === "darwin") {
      const checkFromMenu = async () => {
        const s = await checkUpdates();
        if (s.status === "current" && win) void dialog.showMessageBox(win, { type: "info", message: fill(words().currentDialog, app.getVersion()) });
        else void offer();
      };
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          { label: app.name, submenu: [{ role: "about" }, { label: `${words().check}…`, click: () => void checkFromMenu() }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] },
          { role: "editMenu" },
          { role: "viewMenu" },
          { role: "windowMenu" },
        ]),
      );
    } else Menu.setApplicationMenu(null);
    createWindow();
    setupUpdates();
    void openLink(linkInArgs(process.argv));
    app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
  });
  // An update ready on a Mac without a Developer ID goes in when the app quits, like on Windows.
  app.on("will-quit", () => {
    swapAndQuit(false);
    void local?.running.close();
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

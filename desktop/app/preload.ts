// The bridge the minuteca web sees as window.minutecaDesktop (src/web/lib/desktop.js). It runs
// sandboxed and exposes sign-in, where meetings live, local transcription, local models and updates
// only: no file system, no Node.
import { contextBridge, ipcRenderer } from "electron";

type Progress = { step: string; done?: number; total?: number };

let listener: ((p: Progress) => void) | null = null;
ipcRenderer.on("desktop:progress", (_e, p: Progress) => listener?.(p));
const updateListeners = new Set<(u: unknown) => void>();
ipcRenderer.on("desktop:update", (_e, u: unknown) => updateListeners.forEach((f) => f(u)));
const cloudListeners = new Set<() => void>();
ipcRenderer.on("desktop:cloud", () => cloudListeners.forEach((f) => f()));

async function call(channel: string, ...args: unknown[]) {
  const r = (await ipcRenderer.invoke(channel, ...args)) as { value?: unknown; error?: string } | undefined;
  if (r?.error) throw Object.assign(new Error(r.error), { code: r.error });
  return r?.value;
}

contextBridge.exposeInMainWorld("minutecaDesktop", {
  requestLink: (email: string) => call("desktop:requestLink", String(email)),
  signInWithCode: (email: string, code: string) => call("desktop:signInWithCode", String(email), String(code)),
  transcribe: async (meetingId: string, onProgress?: (p: Progress) => void, options?: { model?: string; language?: string }) => {
    listener = typeof onProgress === "function" ? onProgress : null;
    try {
      return await call("desktop:transcribe", String(meetingId), {
        model: typeof options?.model === "string" ? options.model : undefined,
        language: typeof options?.language === "string" ? options.language : undefined,
      });
    } finally {
      listener = null;
    }
  },
  // Local speech models (ADR 0007): this computer, the catalog, and downloading or deleting one.
  models: () => call("desktop:models"),
  downloadModel: async (id: string, onProgress?: (p: Progress) => void) => {
    listener = typeof onProgress === "function" ? onProgress : null;
    try {
      return await call("desktop:model", "download", String(id));
    } finally {
      listener = null;
    }
  },
  deleteModel: (id: string) => call("desktop:model", "delete", String(id)),
  cancel: () => ipcRenderer.send("desktop:cancel"),
  // Where meetings live (docs/adr/0009): this computer without an account, or the cloud account.
  mode: () => call("desktop:mode"),
  setMode: (mode: string) => call("desktop:setMode", String(mode)),
  setLocalOptions: (o: { llmUrl?: string; llmModel?: string; deleteAfterDays?: number }) =>
    call("desktop:setLocalOptions", { llmUrl: String(o?.llmUrl ?? ""), llmModel: String(o?.llmModel ?? ""), deleteAfterDays: Number(o?.deleteAfterDays ?? 0) }),
  // Local mode, phase 2: the cloud account chosen meetings go to (sign-in with requestLink).
  cloudAccount: () => call("desktop:cloudAccount"),
  disconnectCloud: () => call("desktop:disconnectCloud"),
  uploadMeeting: (meetingId: string) => call("desktop:upload", String(meetingId)),
  onCloud: (f: () => void) => {
    if (typeof f !== "function") return () => {};
    cloudListeners.add(f);
    return () => cloudListeners.delete(f);
  },
  // Version and updates: the web shows them in Settings.
  info: () => call("desktop:info"),
  checkForUpdates: () => call("desktop:checkUpdates"),
  installUpdate: () => call("desktop:installUpdate"),
  onUpdate: (f: (u: unknown) => void) => {
    if (typeof f !== "function") return () => {};
    updateListeners.add(f);
    return () => updateListeners.delete(f);
  },
});

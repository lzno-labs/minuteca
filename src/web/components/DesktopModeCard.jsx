import { useEffect, useState } from "react";
import { Check, Cloud, HardDrive, Loader2, Mail } from "lucide-react";
import { messageFor } from "../lib/api";
import { bridgeErrorCode, desktopBridge, hasModes, hasUpload, hostOf } from "../lib/desktop";
import { useI18n } from "../i18n";
import { useConfirm } from "./Confirm";

const card = "rounded-2xl border border-slate-200 bg-surface p-5 shadow-sm";
const input =
  "mt-1 w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 font-mono text-sm text-slate-800 placeholder:font-sans placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200";
// Examples, not words: Ollama's address and a model it serves.
const EXAMPLE_URL = "http://localhost:11434/v1";
const EXAMPLE_MODEL = "llama3.1";
const MODES = [
  ["local", HardDrive, "desktopMode.local", "desktopMode.localHint"],
  ["cloud", Cloud, "desktopMode.cloud", "desktopMode.cloudHint"],
];

/**
 * The desktop app's mode and local options (docs/adr/0009-desktop-local-mode.md), read from the app
 * itself. Each settings card that needs them loads its own copy when it opens.
 */
function useDesktopMode(onMeChange) {
  const bridge = desktopBridge();
  const [state, setState] = useState(null); // { mode, cloud, local }
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!hasModes(bridge)) return;
    bridge.mode().then(setState, () => {});
  }, [bridge]);

  const run = async (key, fn) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError(messageFor(bridgeErrorCode(err), 0));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const saveOptions = (key, patch) =>
    run(key, async () => {
      const next = await bridge.setLocalOptions({ ...state.local, ...patch });
      setState((s) => ({ ...s, local: next }));
      await onMeChange();
    });
  return { bridge, state: hasModes(bridge) ? state : null, busy, error, run, saveOptions };
}

/**
 * Settings, only inside the desktop app: whether meetings live on this computer, without an account,
 * or in the person's cloud account; and in local mode, the cloud account to send meetings to and the
 * 30 day option.
 */
export default function DesktopModeCard({ onMeChange }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const { bridge, state, busy, error, run, saveOptions } = useDesktopMode(onMeChange);
  if (!state) return null;
  const local = state.local;

  const switchTo = async (mode, label) => {
    const ok = await confirm({ title: t("desktopMode.switchTitle", { mode: t(label) }), body: t("desktopMode.switchBody"), confirmLabel: t("desktopMode.switchConfirm") });
    if (ok) run(`mode:${mode}`, () => bridge.setMode(mode));
  };

  const toggleDelete = async (on) => {
    if (on && !(await confirm({ title: t("desktopMode.deleteAfterTitle"), body: t("desktopMode.deleteAfterBody"), confirmLabel: t("desktopMode.deleteAfterConfirm"), danger: true }))) return;
    saveOptions("days", { deleteAfterDays: on ? 30 : 0 });
  };

  return (
    <section className={card}>
      <h2 className="font-semibold text-slate-900">{t("desktopMode.title")}</h2>
      <div className="mt-4 space-y-3">
        {MODES.map(([mode, Icon, label, hint]) => {
          const current = state.mode === mode;
          return (
            <div key={mode} className={`rounded-xl border p-4 ${current ? "border-indigo-300 bg-indigo-50 ring-1 ring-indigo-200" : "border-slate-200"}`}>
              <div className="flex flex-wrap items-center gap-2">
                <Icon className="h-4 w-4 text-slate-500" />
                <span className="font-medium text-slate-900">{t(label)}</span>
                {current && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-600 px-2 py-0.5 text-xs font-medium text-white">
                    <Check className="h-3 w-3" strokeWidth={3} /> {t("desktopMode.current")}
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm text-slate-600">{t(hint, { host: hostOf(state.cloud) })}</p>
              {!current && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => switchTo(mode, label)}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-surface px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  {busy === `mode:${mode}` && <Loader2 className="h-4 w-4 animate-spin" />} {t("desktopMode.use")}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {error}
        </p>
      )}

      {state.mode === "local" && local && (
        <>
          <p className="mt-4 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">{t("desktopMode.backup")}</p>

          {hasUpload(bridge) && <CloudAccount bridge={bridge} host={hostOf(state.cloud)} />}


          <label className="mt-5 flex items-start gap-3 rounded-xl border border-slate-200 p-3">
            <input
              type="checkbox"
              checked={local.deleteAfterDays === 30}
              disabled={busy !== null}
              onChange={(e) => toggleDelete(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 accent-indigo-600"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-slate-800">{t("desktopMode.deleteAfter")}</span>
              <span className="block text-xs text-slate-500">{t("desktopMode.deleteAfterHint")}</span>
            </span>
          </label>
        </>
      )}
    </section>
  );
}

/**
 * A language model on this computer (Ollama, LM Studio) for names and minutes, only in the desktop
 * app's local mode: nothing is sent to anyone.
 */
export function LocalLlmCard({ onMeChange }) {
  const { t } = useI18n();
  const { state, busy, error, saveOptions } = useDesktopMode(onMeChange);
  const [url, setUrl] = useState(null);
  const [model, setModel] = useState(null);
  const [saved, setSaved] = useState(false);
  if (state?.mode !== "local" || !state.local) return null;
  const local = state.local;
  const save = async () => {
    setSaved(false);
    if (await saveOptions("llm", { llmUrl: (url ?? local.llmUrl ?? "").trim(), llmModel: (model ?? local.llmModel ?? "").trim() })) setSaved(true);
  };

  return (
    <section className={card}>
      <h2 className="font-semibold text-slate-900">{t("desktopMode.llmTitle")}</h2>
      <p className="mt-1 text-sm text-slate-600">{t("desktopMode.llmHint")}</p>
      {error && (
        <p role="alert" className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {error}
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="mt-3 grid gap-3 sm:grid-cols-[2fr_1fr]">
          <label className="block text-xs font-medium text-slate-600">
            {t("desktopMode.llmUrl")}
            <input type="url" spellCheck={false} placeholder={EXAMPLE_URL} value={url ?? local.llmUrl ?? ""} onChange={(e) => setUrl(e.target.value)} className={input} />
          </label>
          <label className="block text-xs font-medium text-slate-600">
            {t("desktopMode.llmModel")}
            <input type="text" spellCheck={false} placeholder={EXAMPLE_MODEL} value={model ?? local.llmModel ?? ""} onChange={(e) => setModel(e.target.value)} className={input} />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {busy === "llm" && <Loader2 className="h-4 w-4 animate-spin" />} {t("desktopMode.save")}
          </button>
          <span className="text-xs text-slate-500" role="status">
            {saved ? t("desktopMode.saved") : t("desktopMode.llmOff")}
          </span>
        </div>
      </form>
    </section>
  );
}

/**
 * Local mode, phase 2: the cloud account the person sends chosen meetings to. Signing in is the same
 * email link as the cloud mode; the app keeps that session to itself and the window stays local.
 */
function CloudAccount({ bridge, host }) {
  const { t } = useI18n();
  const [account, setAccount] = useState(undefined); // undefined: loading; null: not connected
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    const load = () => bridge.cloudAccount().then(setAccount, (err) => {
      setAccount(null);
      setError(messageFor(bridgeErrorCode(err, "network"), 0));
    });
    load();
    return bridge.onCloud?.(() => {
      setSent(false);
      load();
    });
  }, [bridge]);

  const act = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(messageFor(bridgeErrorCode(err), 0));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-5">
      <h3 className="text-sm font-semibold text-slate-900">{t("desktopMode.accountTitle")}</h3>
      <p className="mt-1 text-xs text-slate-500">{t("desktopMode.accountHint")}</p>
      {account === undefined ? (
        <Loader2 className="mt-3 h-4 w-4 animate-spin text-slate-400" />
      ) : account ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 ring-1 ring-emerald-200">
            <Cloud className="h-3.5 w-3.5" /> {t("desktopMode.accountConnected", { email: account.email })}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => act(async () => {
              await bridge.disconnectCloud();
              setAccount(null);
            })}
            className="rounded-lg px-2 py-1.5 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-60"
          >
            {t("desktopMode.disconnect")}
          </button>
        </div>
      ) : sent ? (
        <>
          <p className="mt-3 flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-900" role="status">
            <Mail className="h-4 w-4 shrink-0" /> {t("desktopMode.linkSent")}
          </p>
          {/* The code in the same email (ADR 0010), for when it was read on another device. */}
          {typeof bridge.signInWithCode === "function" && (
            <form
              className="mt-2 flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                act(() => bridge.signInWithCode(email.trim(), code));
              }}
            >
              <label className="block min-w-0 flex-1 text-xs font-medium text-slate-600">
                {t("login.codeLabel")}
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 font-mono text-sm tracking-widest focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                />
              </label>
              <button type="submit" disabled={busy} className="rounded-lg border border-indigo-200 px-3 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-60">
                {t("login.codeEnter")}
              </button>
            </form>
          )}
        </>
      ) : (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            act(async () => {
              await bridge.requestLink(email.trim());
              setSent(true);
            });
          }}
        >
          <label className="block min-w-0 flex-1 text-xs font-medium text-slate-600">
            {t("login.email")}
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={input} />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-surface px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} {t("desktopMode.connect")}
          </button>
          <p className="w-full text-xs text-slate-500">{host}</p>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-rose-700">
          {error}
        </p>
      )}
    </div>
  );
}

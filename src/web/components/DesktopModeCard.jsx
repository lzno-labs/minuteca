import { useEffect, useState } from "react";
import { Check, Cloud, HardDrive, Loader2 } from "lucide-react";
import { messageFor } from "../lib/api";
import { bridgeErrorCode, desktopBridge, hasModes, hostOf } from "../lib/desktop";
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
 * Settings, only inside the desktop app (docs/adr/0009-desktop-local-mode.md): whether meetings live
 * on this computer, without an account, or in the person's cloud account; and in local mode, the
 * local language model and the 30 day option.
 */
export default function DesktopModeCard({ onMeChange }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const bridge = desktopBridge();
  const [state, setState] = useState(null); // { mode, cloud, local }
  const [url, setUrl] = useState("");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!hasModes(bridge)) return;
    bridge.mode().then((s) => {
      setState(s);
      setUrl(s.local?.llmUrl ?? "");
      setModel(s.local?.llmModel ?? "");
    }, () => {});
  }, [bridge]);

  if (!hasModes(bridge) || !state) return null;
  const local = state.local;

  const run = async (key, fn) => {
    setBusy(key);
    setError(null);
    setSaved(false);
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

  const switchTo = async (mode, label) => {
    const ok = await confirm({ title: t("desktopMode.switchTitle", { mode: t(label) }), body: t("desktopMode.switchBody"), confirmLabel: t("desktopMode.switchConfirm") });
    if (ok) run(`mode:${mode}`, () => bridge.setMode(mode));
  };

  const saveOptions = (key, patch) =>
    run(key, async () => {
      const next = await bridge.setLocalOptions({ ...local, ...patch });
      setState((s) => ({ ...s, local: next }));
      await onMeChange();
      if (key === "llm") setSaved(true);
    });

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

          <form
            className="mt-5"
            onSubmit={(e) => {
              e.preventDefault();
              saveOptions("llm", { llmUrl: url.trim(), llmModel: model.trim() });
            }}
          >
            <h3 className="text-sm font-semibold text-slate-900">{t("desktopMode.llmTitle")}</h3>
            <p className="mt-1 text-xs text-slate-500">{t("desktopMode.llmHint")}</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-[2fr_1fr]">
              <label className="block text-xs font-medium text-slate-600">
                {t("desktopMode.llmUrl")}
                <input type="url" spellCheck={false} placeholder={EXAMPLE_URL} value={url} onChange={(e) => setUrl(e.target.value)} className={input} />
              </label>
              <label className="block text-xs font-medium text-slate-600">
                {t("desktopMode.llmModel")}
                <input type="text" spellCheck={false} placeholder={EXAMPLE_MODEL} value={model} onChange={(e) => setModel(e.target.value)} className={input} />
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

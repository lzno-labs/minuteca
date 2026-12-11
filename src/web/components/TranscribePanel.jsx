import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, KeyRound, Laptop, Loader2, RotateCcw, Sparkles, X } from "lucide-react";
import { api, messageFor } from "../lib/api";
import { bridgeErrorCode, chosenLocalModel, desktopBridge, hasLocalModels, progressFraction, progressText, timeLeft, timeLeftText } from "../lib/desktop";
import { startTranscription } from "../lib/cloud";
import { AUDIO_LANGUAGES } from "../lib/browser";
import { keySource, PROVIDER_IDS, usableProvider } from "../lib/providers";
import { formatDuration } from "../lib/format";
import { useI18n } from "../i18n";
import Dialog from "./Dialog";

/**
 * The main action of a meeting that is not transcribed yet. Says where the audio goes and who
 * pays before anything leaves. The first time a person uses a provider, it asks for permission
 * (stored on the server, which refuses without it).
 */
export default function TranscribePanel({ meeting, me, onMeChange, onStarted, onOpenSettings, settings, again = false, onCancel }) {
  const { t } = useI18n();
  // In the desktop app, transcribing on the computer comes first (ADR 0005).
  const bridge = desktopBridge();
  const ids = bridge ? ["local", ...PROVIDER_IDS] : PROVIDER_IDS;
  const [provider, setProvider] = useState(() => {
    if (bridge && (!again || meeting.provider !== "local")) return "local";
    // Transcribing again: start with a provider other than the current one, to compare.
    const usable = PROVIDER_IDS.filter((id) => keySource(me, id));
    if (again) return usable.find((id) => id !== meeting.provider) ?? usable[0] ?? "deepgram";
    return usableProvider(me) ?? me?.provider ?? "deepgram";
  });
  const [language, setLanguage] = useState(settings?.language ?? "es");
  const [options, setOptions] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(null);
  // First report of the current step with a measurable progress: the speed is measured from there.
  const firstReport = useRef(null);
  const [localModels, setLocalModels] = useState(null);
  const local = provider === "local";
  // Which local model will run, and whether it downloads first (desktop app 0.1.2 and later).
  useEffect(() => {
    if (local && hasLocalModels(bridge)) bridge.models().then((d) => setLocalModels(d.models), () => {});
  }, [local, bridge]);
  const localModelId = localModels ? chosenLocalModel(localModels, settings?.localModel) : null;
  const localModel = localModels?.find((m) => m.id === localModelId) ?? null;
  const source = local ? "local" : keySource(me, provider);
  const name = t(`providers.${provider}.name`);
  const languageLabel = t(`audioLanguages.${AUDIO_LANGUAGES.find((l) => l.value === language)?.key ?? "auto"}`);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await startTranscription(meeting.id, { provider, language: provider !== "deepgram" && language === "multi" ? "" : language, again });
      onStarted?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const runLocal = async () => {
    setBusy(true);
    setError(null);
    setProgress(null);
    firstReport.current = null;
    const onProgress = (p) => {
      const at = Date.now();
      const fraction = progressFraction(p);
      if (fraction === null) firstReport.current = null;
      else if (firstReport.current?.step !== p.step) firstReport.current = { step: p.step, at, fraction };
      setProgress({ ...p, fraction, left: fraction === null ? null : timeLeft(firstReport.current, { at, fraction }) });
    };
    try {
      // Whisper is told the audio's language; Parakeet detects it on its own.
      await bridge.transcribe(meeting.id, onProgress, { model: localModelId ?? undefined, language: language === "multi" ? "" : language });
      onStarted?.();
    } catch (err) {
      const code = bridgeErrorCode(err);
      setError(code === "cancelled" ? t("local.cancelled") : t("local.failed", { reason: messageFor(code, 0) }));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  // The audio stays on the computer, so there is no provider to give permission to.
  const go = () => (local ? runLocal() : me.consents.includes(provider) ? run() : setAsking(true));

  if (local && busy) {
    const { key, values } = progressText(progress);
    const measured = progress?.fraction !== null && progress?.fraction !== undefined;
    const left = measured ? timeLeftText(progress.step, progress.left) : null;
    return (
      <section className="space-y-3 rounded-2xl border border-indigo-200 bg-indigo-50 p-5 text-indigo-900" role="status" aria-live="polite">
        <div className="flex items-center gap-3">
          <Loader2 className="h-6 w-6 shrink-0 animate-spin" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{t(key, values)}</p>
            {left && <p className="text-sm font-medium text-indigo-800">{t(left.key, left.values)}</p>}
            <p className="text-sm text-indigo-700">{t("local.keepOpen")}</p>
          </div>
          <button
            type="button"
            onClick={() => bridge.cancel()}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-3 py-1.5 text-sm font-medium text-indigo-700 hover:bg-indigo-100"
          >
            <X className="h-4 w-4" /> {t("local.cancel")}
          </button>
        </div>
        {measured && (
          <div className="h-1.5 overflow-hidden rounded-full bg-indigo-100" aria-hidden="true">
            <div className="h-full rounded-full bg-indigo-500 transition-all" style={{ width: `${100 * progress.fraction}%` }} />
          </div>
        )}
      </section>
    );
  }

  const accept = async () => {
    setAsking(false);
    try {
      await api("/me/consents", { method: "PUT", body: { provider, granted: true } });
      await onMeChange?.();
      await run();
    } catch (err) {
      setError(err.message);
    }
  };

  if (meeting.status === "transcribing") {
    return (
      <section className="rounded-2xl border border-indigo-200 bg-indigo-50 p-5 text-indigo-900" role="status" aria-live="polite">
        <div className="flex items-center gap-3">
          <Loader2 className="h-6 w-6 shrink-0 animate-spin" />
          <div>
            <p className="font-semibold">{t("transcribe.inProgress", { provider: t(`providers.${meeting.provider}.name`) })}</p>
            <p className="text-sm text-indigo-700">{t("transcribe.canLeave")}</p>
          </div>
        </div>
      </section>
    );
  }

  const select = "w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200";

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-surface p-5 shadow-sm">
      <div className="flex items-start gap-3">
        <span
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
            meeting.status === "error" ? "bg-rose-50 text-rose-600" : "bg-indigo-50 text-indigo-600"
          }`}
        >
          {meeting.status === "error" ? <AlertTriangle className="h-5 w-5" /> : <Sparkles className="h-5 w-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-slate-900">{again ? t("transcribe.againTitle") : meeting.status === "error" ? t("transcribe.retryTitle") : t("transcribe.ready")}</h2>
          <p className="text-sm text-slate-600" role={meeting.status === "error" ? "alert" : undefined}>
            {again
              ? t("transcribe.againHint")
              : meeting.status === "error"
              ? t("transcribe.failed", { reason: t(`errors.${meeting.error}`) })
              : meeting.duration
                ? t("transcribe.readyHint", { duration: formatDuration(meeting.duration) })
                : t("transcribe.readyHintNoLength")}
          </p>
        </div>
        {again && (
          <button type="button" onClick={onCancel} className="shrink-0 rounded-lg px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100">
            {t("common.cancel")}
          </button>
        )}
      </div>

      {ids.length > 1 && (
        <label className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span>{t("transcribe.with")}</span>
          <select value={provider} onChange={(e) => setProvider(e.target.value)} disabled={busy} className="rounded-lg border border-slate-300 bg-surface py-1.5 pl-2 pr-7 text-sm font-medium text-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200">
            {ids.map((id) => (
              <option key={id} value={id}>
                {t(`providers.${id}.name`)}
                {id === "local" || keySource(me, id) ? "" : ` (${t("transcribe.noKeyShort")})`}
              </option>
            ))}
          </select>
        </label>
      )}

      {local ? (
        <>
          <button
            type="button"
            onClick={go}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 sm:w-auto"
          >
            <Laptop className="h-4 w-4" />
            {t("local.start")}
          </button>
          {localModel ? (
            <p className="text-xs leading-relaxed text-slate-500">
              {t("local.explainModel", { model: localModel.name })}{" "}
              {!localModel.downloaded && t("local.firstDownload", { size: Math.round(localModel.size / 1e6) })}{" "}
              <button type="button" onClick={onOpenSettings} className="font-medium text-indigo-700 hover:underline">
                {t("local.changeModel")}
              </button>
            </p>
          ) : (
            <p className="text-xs leading-relaxed text-slate-500">{t("local.explain")}</p>
          )}
        </>
      ) : source ? (
        <>
          <button
            type="button"
            onClick={go}
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60 sm:w-auto"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : meeting.status === "error" ? <RotateCcw className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
            {t("transcribe.startWith", { provider: name })}
          </button>
          <p className="text-xs leading-relaxed text-slate-500">
            {t("transcribe.destination", { provider: name, where: t(`providers.${provider}.where`) })}{" "}
            {t(source === "own" ? "transcribe.paidOwn" : "transcribe.paidHosted", { provider: name })}
          </p>
        </>
      ) : (
        <div className="space-y-3 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
          <p>{t("transcribe.noKey", { provider: name })}</p>
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-3.5 py-2 font-semibold text-white hover:bg-amber-700"
          >
            <KeyRound className="h-4 w-4" /> {t("transcribe.addKey")}
          </button>
        </div>
      )}

      {/* Cloud providers and Whisper can be told the language; Parakeet detects it on its own. */}
      {local && localModel?.kind === "parakeet" && <p className="text-xs leading-relaxed text-slate-500">{t("local.parakeetLanguage")}</p>}
      {(!local || localModel?.kind === "whisper") && (
        <div>
          <button
            type="button"
            onClick={() => setOptions((o) => !o)}
            aria-expanded={options}
            className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"
          >
            {t("transcribe.languageOption", { language: languageLabel })}
            <ChevronDown className={`h-4 w-4 transition ${options ? "rotate-180" : ""}`} />
          </button>
          {options && (
            <label className="mt-3 block max-w-xs space-y-1 text-sm font-medium text-slate-700">
              <span>{t("recorder.audioLanguage")}</span>
              <select value={language} onChange={(e) => setLanguage(e.target.value)} className={select}>
                {AUDIO_LANGUAGES.map((l) => (
                  <option key={l.value} value={l.value}>
                    {t(`audioLanguages.${l.key}`)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {error && <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}

      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title={t("consent.title", { provider: name })}
        actions={
          <>
            <button type="button" onClick={() => setAsking(false)} className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">
              {t("common.cancel")}
            </button>
            <button type="button" autoFocus onClick={accept} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
              {t("consent.accept")}
            </button>
          </>
        }
      >
        <p>{t("consent.body", { provider: name, where: t(`providers.${provider}.where`) })}</p>
        <p>{t(`providers.${provider}.privacy`)}</p>
        <p>{t("consent.others")}</p>
        <p className="text-xs text-slate-500">{t("consent.revoke", { provider: name })}</p>
      </Dialog>
    </section>
  );
}

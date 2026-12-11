import { useState } from "react";
import { ArrowLeft, AudioLines, Check, Download, ExternalLink, KeyRound, Loader2, LogOut, MonitorSmartphone, ShieldCheck, Smartphone, Sparkles, Trash2, UserRound, UserX } from "lucide-react";
import { api } from "../lib/api";
import { db } from "../lib/db";
import { PROVIDER_IDS } from "../lib/providers";
import { useI18n } from "../i18n";
import { useConfirm } from "./Confirm";
import LanguageSwitch from "./LanguageSwitch";
import LlmSettings from "./LlmSettings";
import DesktopAppCard from "./DesktopAppCard";
import DesktopModeCard, { LocalLlmCard } from "./DesktopModeCard";
import LocalModels from "./LocalModels";
import { LegalLinks } from "./LoginScreen";

const card = "rounded-2xl border border-slate-200 bg-surface p-5 shadow-sm";

/** Settings come in groups, one shown at a time, so each screen stays short. */
const SECTIONS = [
  ["transcription", AudioLines],
  ["minutes", Sparkles],
  ["apps", MonitorSmartphone],
  ["account", UserRound],
];

/** How long meetings are kept: in the cloud, or on this computer in the desktop app's local mode. */
function dataHint(t, me) {
  if (!me.localMode) return t("settings.dataHint", { days: me.retentionDays });
  if (me.retentionDays > 0) return t("settings.dataHintLocalDays", { days: me.retentionDays });
  return t("settings.dataHintLocal");
}
const input =
  "min-w-0 basis-full rounded-lg border border-slate-300 bg-surface px-3 py-2.5 font-mono sm:flex-1 sm:basis-0 text-sm text-slate-800 placeholder:font-sans placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200";

/**
 * Settings in four groups: transcription (models on this computer, providers, each person's own keys
 * as in docs/design/own-provider-keys.md, permissions, usage), AI minutes, apps, and account and data.
 */
export default function SettingsPanel({ me, onMeChange, onBack, onSignOut, settings, onSettingsChange, section, onSectionChange }) {
  const { t, locale } = useI18n();
  const current = SECTIONS.some(([id]) => id === section) ? section : SECTIONS[0][0];
  // Arrow keys move between the groups, as in any tab list.
  const moveTab = (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = SECTIONS.findIndex(([id]) => id === current);
    const next = SECTIONS[(i + step + SECTIONS.length) % SECTIONS.length][0];
    onSectionChange?.(next);
    document.getElementById(`settings-tab-${next}`)?.focus();
  };
  const confirm = useConfirm();
  const [editing, setEditing] = useState(null); // provider whose key form is open
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const minutes = (s) => new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.ceil((s || 0) / 60));

  const run = async (key, fn) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await onMeChange();
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const saveKey = async (provider) => {
    if (await run(`key:${provider}`, () => api(`/keys/${provider}`, { method: "PUT", body: { key: draft.trim() } }))) {
      setDraft("");
      setEditing(null);
    }
  };
  const removeKey = async (provider) => {
    const name = t(`providers.${provider}.name`);
    if (await confirm({ title: t("settings.removeKeyTitle", { provider: name }), body: t("settings.removeKeyConfirm"), confirmLabel: t("settings.removeKey"), danger: true })) {
      run(`del:${provider}`, () => api(`/keys/${provider}`, { method: "DELETE" }));
    }
  };
  /** Deletes the account and everything in it (ADR 0010); the person types their email to confirm. */
  const deleteAccount = async () => {
    const ok = await confirm({
      title: t("settings.deleteAccountTitle"),
      body: t("settings.deleteAccountBody"),
      typeToConfirm: { label: t("settings.deleteAccountType", { email: me.email }), value: me.email },
      confirmLabel: t("settings.deleteAccount"),
      danger: true,
    });
    if (!ok) return;
    setBusy("account");
    setError(null);
    try {
      await api("/me", { method: "DELETE", body: { email: me.email } });
      try {
        await db.delete();
      } catch {
        // Another tab holds the local copies; they go at its next sign-out.
      }
      window.location.replace("/?cuenta-borrada");
    } catch (err) {
      setError(err.message);
      setBusy(null);
    }
  };
  const revoke = async (provider) => {
    const name = t(`providers.${provider}.name`);
    if (await confirm({ title: t("settings.revokeTitle", { provider: name }), body: t("settings.revokeConfirm", { provider: name }), confirmLabel: t("settings.revoke") })) {
      run(`consent:${provider}`, () => api("/me/consents", { method: "PUT", body: { provider, granted: false } }));
    }
  };

  return (
    <div className="space-y-5">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="h-4 w-4" /> {t("users.back")}
      </button>
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">{t("settings.title")}</h1>
        <p className="mt-1 text-sm text-slate-600">{t("settings.subtitle")}</p>
      </header>

      {error && (
        <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </p>
      )}

      <div role="tablist" aria-label={t("settings.sectionsLabel")} onKeyDown={moveTab} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {SECTIONS.map(([id, Icon]) => {
          const on = id === current;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`settings-tab-${id}`}
              aria-selected={on}
              aria-controls="settings-panel"
              tabIndex={on ? 0 : -1}
              onClick={() => onSectionChange?.(id)}
              className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium transition ${
                on ? "border-indigo-300 bg-indigo-50 text-indigo-800 ring-1 ring-indigo-200" : "border-slate-200 bg-surface text-slate-600 hover:bg-slate-50 hover:text-slate-900"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" /> <span className="truncate">{t(`settings.sections.${id}`)}</span>
            </button>
          );
        })}
      </div>

      <div role="tabpanel" id="settings-panel" aria-labelledby={`settings-tab-${current}`} className="space-y-5">
        {current === "transcription" && (
          <>
            <LocalModels settings={settings} onSettingsChange={onSettingsChange} />
            <section className={card}>
              <h2 className="font-semibold text-slate-900">{t("settings.providers")}</h2>
              <p className="mt-1 text-sm text-slate-600">{t("settings.providersHint")}</p>
              {!me.keysEnabled && <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">{t("settings.keysDisabled")}</p>}

              <div role="radiogroup" aria-label={t("settings.providers")} className="mt-4 space-y-3">
                {PROVIDER_IDS.map((id) => {
                  const p = me.providers.find((x) => x.id === id) || {};
                  const chosen = me.provider === id;
                  const name = t(`providers.${id}.name`);
                  const consented = me.consents.includes(id);
                  return (
                    <div key={id} className={`rounded-xl border p-4 transition ${chosen ? "border-indigo-300 bg-indigo-50 ring-1 ring-indigo-200" : "border-slate-200"}`}>
                      <div className="flex items-start gap-3">
                        <button
                          type="button"
                          role="radio"
                          aria-checked={chosen}
                          aria-label={t("settings.useProvider", { provider: name })}
                          disabled={busy !== null}
                          onClick={() => !chosen && run(`use:${id}`, () => api("/me/provider", { method: "PUT", body: { provider: id } }))}
                          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                            chosen ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 hover:border-indigo-400"
                          }`}
                        >
                          {chosen && <Check className="h-3 w-3" strokeWidth={3} />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-slate-900">{name}</span>
                            {p.ownKey ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800 ring-1 ring-emerald-200">
                                <KeyRound className="h-3 w-3" /> {t("settings.ownKey", { last4: p.ownKey.last4 })}
                              </span>
                            ) : p.hosted ? (
                              <span className="rounded-full bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-800 ring-1 ring-sky-200">{t("settings.hostedKey")}</span>
                            ) : (
                              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">{t("settings.noKey")}</span>
                            )}
                            {consented && (
                              <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /> {t("settings.consentedShort")}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs leading-relaxed text-slate-500">
                            {t(`providers.${id}.where`)} · {t(`providers.${id}.privacy`)}
                          </p>

                          {editing === id ? (
                            <form
                              className="mt-3 flex flex-wrap gap-2"
                              onSubmit={(e) => {
                                e.preventDefault();
                                saveKey(id);
                              }}
                            >
                              <input
                                type="password"
                                autoFocus
                                autoComplete="off"
                                spellCheck={false}
                                placeholder={t("settings.pasteKey")}
                                value={draft}
                                onChange={(e) => setDraft(e.target.value)}
                                className={input}
                                aria-label={t("settings.keyFor", { provider: name })}
                              />
                              <button
                                type="submit"
                                disabled={!draft.trim() || busy !== null}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                              >
                                {busy === `key:${id}` && <Loader2 className="h-4 w-4 animate-spin" />} {t("settings.saveKey")}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditing(null);
                                  setDraft("");
                                }}
                                className="rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-100"
                              >
                                {t("common.cancel")}
                              </button>
                              <p className="w-full text-xs text-slate-500">{t("settings.keySafety")}</p>
                            </form>
                          ) : (
                            me.keysEnabled && (
                              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDraft("");
                                    setEditing(id);
                                  }}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-surface px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
                                >
                                  <KeyRound className="h-3.5 w-3.5" /> {t(p.ownKey ? "settings.changeKey" : "settings.addKey")}
                                </button>
                                {p.ownKey && (
                                  <button type="button" onClick={() => removeKey(id)} className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-700">
                                    <Trash2 className="h-3.5 w-3.5" /> {t("settings.removeKey")}
                                  </button>
                                )}
                                {consented && (
                                  <button type="button" onClick={() => revoke(id)} className="rounded-lg px-2 py-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800">
                                    {t("settings.revoke")}
                                  </button>
                                )}
                              </div>
                            )
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
            <section className={card}>
              <h2 className="font-semibold text-slate-900">{t("settings.usage")}</h2>
              <dl className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl bg-slate-50 p-4">
                  <dt className="text-sm text-slate-500">{t("settings.usageOwn")}</dt>
                  <dd className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{t("settings.minutes", { n: minutes(me.usage.ownSeconds) })}</dd>
                </div>
                {me.hosted && (
                  <div className="rounded-xl bg-slate-50 p-4">
                    <dt className="text-sm text-slate-500">{t(me.hosted.scope === "person" ? "settings.usageFree" : "settings.usageHosted")}</dt>
                    <dd className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{t("settings.minutes", { n: minutes(me.usage.hostedSeconds) })}</dd>
                    <dd className="mt-2">
                      <div className="h-1.5 overflow-hidden rounded-full bg-slate-200" aria-hidden>
                        <div
                          className="h-full rounded-full bg-sky-500"
                          style={{ width: `${Math.min(100, (100 * (me.hosted.capSeconds - me.hosted.remainingSeconds)) / Math.max(1, me.hosted.capSeconds))}%` }}
                        />
                      </div>
                      <p className="mt-1.5 text-xs text-slate-500">
                        {t(me.hosted.scope === "person" ? "settings.hostedLeftPerson" : "settings.hostedLeft", { left: minutes(me.hosted.remainingSeconds), cap: minutes(me.hosted.capSeconds) })}
                      </p>
                    </dd>
                  </div>
                )}
              </dl>
            </section>
          </>
        )}

        {current === "minutes" && (
          <>
            <LlmSettings me={me} onMeChange={onMeChange} />
            <LocalLlmCard onMeChange={onMeChange} />
          </>
        )}

        {current === "apps" && (
          <>
            {/* The iPhone recorder sends to the cloud account, so it does not belong to the desktop app's local mode. */}
            {!me.localMode && (
              <section className={card}>
                <h2 className="flex items-center gap-2 font-semibold text-slate-900">
                  <Smartphone className="h-4 w-4 text-slate-500" /> {t("settings.iosTitle")}
                </h2>
                <p className="mt-1 text-sm text-slate-600">{t("settings.iosHint")}</p>
              </section>
            )}
            <DesktopAppCard />
          </>
        )}

        {current === "account" && (
          <>
            <DesktopModeCard onMeChange={onMeChange} />
            <section className={card}>
              <h2 className="font-semibold text-slate-900">{t("settings.data")}</h2>
              <p className="mt-1 text-sm text-slate-600">{dataHint(t, me)}</p>
              {/* Deleting the cloud copy of the audio means nothing when there is no cloud (desktop local mode). */}
              {!me.localMode && (
                <label className="mt-4 flex items-start gap-3 rounded-xl border border-slate-200 p-3">
                  <input
                    type="checkbox"
                    checked={Boolean(me.deleteAudio)}
                    disabled={busy !== null}
                    onChange={(e) => run("audio", () => api("/me/audio", { method: "PUT", body: { deleteAudio: e.target.checked } }))}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 accent-indigo-600"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-slate-800">{t("settings.deleteAudio")}</span>
                    <span className="block text-xs text-slate-500">{t("settings.deleteAudioHint")}</span>
                  </span>
                </label>
              )}
              <a
                href="/api/export"
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-surface px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-4 w-4" /> {t("settings.exportAll")}
              </a>
            </section>
            <section className={card}>
              <h2 className="font-semibold text-slate-900">{t("settings.account")}</h2>
              <dl className="mt-3 space-y-3 text-sm">
                {!me.localMode && (
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-500">{t("settings.email")}</dt>
                    <dd className="truncate font-medium text-slate-900">{me.email}</dd>
                  </div>
                )}
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-500">{t("common.interfaceLanguage")}</dt>
                  <dd>
                    <LanguageSwitch />
                  </dd>
                </div>
              </dl>
              <div className="mt-4 flex flex-wrap gap-2">
                <a href="https://lzno.app" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-100">
                  <ExternalLink className="h-4 w-4" /> {t("settings.about")}
                </a>
                {/* The desktop app's local mode has nobody to sign out (docs/adr/0009). */}
                {!me.localMode && (
                  <button type="button" onClick={onSignOut} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-rose-700 hover:bg-rose-50">
                    <LogOut className="h-4 w-4" /> {t("app.signOut")}
                  </button>
                )}
              </div>
              <LegalLinks info={me} className="mt-3 text-xs text-slate-500" />
              {!me.localMode && (
                <div className="mt-4 border-t border-slate-100 pt-4">
                  <button
                    type="button"
                    onClick={deleteAccount}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-2 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                  >
                    {busy === "account" ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserX className="h-4 w-4" />} {t("settings.deleteAccount")}
                  </button>
                  <p className="mt-1.5 text-xs text-slate-500">{t("settings.deleteAccountHint")}</p>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}

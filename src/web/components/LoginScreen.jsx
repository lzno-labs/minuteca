import { useEffect, useState } from "react";
import { Loader2, Mail, Mic } from "lucide-react";
import { api, ApiError, messageFor } from "../lib/api";
import { bridgeErrorCode, desktopBridge, hasModes } from "../lib/desktop";
import { useI18n } from "../i18n";
import LanguageSwitch from "./LanguageSwitch";

export function Shell({ children, icon }) {
  return (
    <div className="relative flex min-h-screen items-center justify-center bg-gradient-to-br from-indigo-50 via-slate-50 to-slate-100 p-4">
      <LanguageSwitch className="absolute right-4 top-4" />
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-surface p-8 text-center shadow-xl">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-lg">
          {icon ?? <Mic className="h-7 w-7" />}
        </div>
        {children}
      </div>
    </div>
  );
}

/** The privacy notice and terms of use, when the server has them (open sign-up, ADR 0010). */
export function LegalLinks({ info, className = "" }) {
  const { t } = useI18n();
  if (!info?.privacyUrl && !info?.termsUrl) return null;
  return (
    <span className={`inline-flex flex-wrap justify-center gap-x-3 gap-y-1 ${className}`}>
      {info.termsUrl && (
        <a href={info.termsUrl} target="_blank" rel="noreferrer" className="underline hover:text-slate-700">
          {t("common.terms")}
        </a>
      )}
      {info.privacyUrl && (
        <a href={info.privacyUrl} target="_blank" rel="noreferrer" className="underline hover:text-slate-700">
          {t("common.privacy")}
        </a>
      )}
    </span>
  );
}

/**
 * Sign in without a password: we email a one-time link and a code (docs/adr/0010-open-signup.md).
 * With open sign-up, the first sign-in creates the account.
 */
export default function LoginScreen() {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [state, setState] = useState("idle"); // idle | sending | sent | checking
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);
  const deleted = new URLSearchParams(window.location.search).has("cuenta-borrada");

  useEffect(() => {
    api("/info")
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);

  const bridge = desktopBridge();
  // The desktop app keeps its own secret for the code too; older versions only take the link.
  const canUseCode = !bridge || typeof bridge.signInWithCode === "function";
  const open = info?.signup === "open";
  const show = (err) => setError(bridge && !(err instanceof ApiError) ? messageFor(bridgeErrorCode(err)) : err.message);

  const submit = async (e) => {
    e.preventDefault();
    setState("sending");
    setError(null);
    try {
      // In the desktop app the app itself asks for the link, with its own secret (ADR 0003 and 0005).
      if (bridge) await bridge.requestLink(email.trim());
      else await api("/auth/link", { method: "POST", body: { email: email.trim() } });
      setState("sent");
    } catch (err) {
      show(err);
      setState("idle");
    }
  };

  const enterWithCode = async (e) => {
    e.preventDefault();
    setState("checking");
    setError(null);
    try {
      if (bridge) await bridge.signInWithCode(email.trim(), code);
      else {
        await api("/auth/code", { method: "POST", body: { email: email.trim(), code } });
        window.location.replace("/");
      }
    } catch (err) {
      show(err);
      setState("sent");
    }
  };

  return (
    <Shell>
      <h1 className="text-2xl font-bold tracking-tight">minuteca</h1>
      <p className="mt-2 text-sm text-slate-600">{t("login.tagline")}</p>
      {deleted && state === "idle" && (
        <p className="mt-4 rounded-xl bg-slate-100 p-3 text-sm text-slate-700" role="status">
          {t("login.deleted")}
        </p>
      )}
      {state === "sent" || state === "checking" ? (
        <>
          <div className="mt-6 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900" role="status">
            <Mail className="mx-auto mb-2 h-6 w-6" />
            <p className="font-semibold">{t("login.sentTitle")}</p>
            <p className="mt-1">{t(open ? "login.sentOpen" : "login.sent", { email: email.trim() })}</p>
          </div>
          {canUseCode && (
            <form onSubmit={enterWithCode} className="mt-4 space-y-2 text-left">
              <label className="block text-sm font-medium text-slate-700">
                {t("login.codeLabel")}
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-center font-mono text-lg tracking-widest focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                />
              </label>
              <button
                type="submit"
                disabled={state === "checking"}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-indigo-200 bg-surface px-4 py-2.5 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-60"
              >
                {state === "checking" && <Loader2 className="h-4 w-4 animate-spin" />}
                {t("login.codeEnter")}
              </button>
            </form>
          )}
          <button
            type="button"
            onClick={() => {
              setState("idle");
              setCode("");
              setError(null);
            }}
            className="mt-3 text-sm text-slate-500 hover:underline"
          >
            {t("login.otherEmail")}
          </button>
        </>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-3 text-left">
          <label className="block text-sm font-medium text-slate-700">
            {t("login.email")}
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
            />
          </label>
          <button
            type="submit"
            disabled={state === "sending"}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60"
          >
            {state === "sending" && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("login.sendLink")}
          </button>
          <p className="text-xs text-slate-500">{t(open ? "login.openHint" : "login.onlyList")}</p>
          {open && (info.privacyUrl || info.termsUrl) && <p className="text-xs text-slate-500">{t("login.legal")}</p>}
        </form>
      )}
      {error && <p className="mt-3 text-sm text-rose-600">{error}</p>}
      <p className="mt-6 text-xs text-slate-400">{t("login.retention")}</p>
      <LegalLinks info={info} className="mt-2 text-xs text-slate-400" />
      {/* The desktop app also works without an account (docs/adr/0009); it restarts in that mode. */}
      {hasModes(bridge) && (
        <button type="button" onClick={() => bridge.setMode("local").catch(() => {})} className="mt-4 text-sm font-medium text-indigo-700 hover:underline">
          {t("desktopMode.useLocal")}
        </button>
      )}
    </Shell>
  );
}

/**
 * /acceso?t=…: the page the email link opens. Mail scanners open links on their own, so the
 * session starts only when the person taps the button. Links asked by the iOS recorder
 * (&app=1) open the recorder instead, and those asked by the desktop app (&app=desktop) open that
 * app; each finishes the sign-in with its own secret.
 */
export function AccessScreen() {
  const { t } = useI18n();
  const params = new URLSearchParams(window.location.search);
  const token = params.get("t") || "";
  const app = params.get("app");
  const forApp = app === "1" || app === "desktop";
  const words = app === "desktop" ? { hint: "access.desktopHint", open: "access.openDesktop", only: "access.desktopOnlyHere" } : { hint: "access.appHint", open: "access.openApp", only: "access.appOnlyHere" };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const enter = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/auth/session", { method: "POST", body: { token } });
      window.location.replace("/");
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Shell>
      <h1 className="text-2xl font-bold tracking-tight">minuteca</h1>
      {forApp ? (
        <>
          <p className="mt-2 text-sm text-slate-600">{t(words.hint)}</p>
          <a
            href={`minuteca://acceso?t=${encodeURIComponent(token)}`}
            className="mt-6 flex w-full items-center justify-center rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700"
          >
            {t(words.open)}
          </a>
          <p className="mt-3 text-xs text-slate-500">{t(words.only)}</p>
        </>
      ) : (
        <>
          <p className="mt-2 text-sm text-slate-600">{t("access.webHint")}</p>
          <button
            type="button"
            onClick={enter}
            disabled={busy || !token}
            className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("access.enter")}
          </button>
        </>
      )}
      {error && (
        <p className="mt-3 text-sm text-rose-600">
          {error}{" "}
          <a href="/" className="underline">
            {t("access.askAgain")}
          </a>
        </p>
      )}
    </Shell>
  );
}

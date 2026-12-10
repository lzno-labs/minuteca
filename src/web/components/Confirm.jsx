import { createContext, useCallback, useContext, useRef, useState } from "react";
import { useI18n } from "../i18n";
import Dialog from "./Dialog";

const ConfirmContext = createContext(null);

/**
 * In-app confirmation instead of the browser's confirm(): readable in both themes, with the
 * consequence spelled out. const confirm = useConfirm(); if (await confirm({...})) ...
 * With typeToConfirm: { label, value }, the button works only once that value is typed (for
 * what cannot be undone, like deleting an account).
 */
export function ConfirmProvider({ children }) {
  const { t } = useI18n();
  const [ask, setAsk] = useState(null);
  const [typed, setTyped] = useState("");
  const resolver = useRef(null);

  const confirm = useCallback(
    (options) =>
      new Promise((resolve) => {
        resolver.current = resolve;
        setTyped("");
        setAsk(options);
      }),
    [],
  );
  const close = (value) => {
    resolver.current?.(value);
    resolver.current = null;
    setAsk(null);
  };
  const need = ask?.typeToConfirm;
  const ready = !need || typed.trim().toLowerCase() === String(need.value).trim().toLowerCase();

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Dialog
        open={Boolean(ask)}
        onClose={() => close(false)}
        title={ask?.title}
        actions={
          <>
            <button type="button" onClick={() => close(false)} className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">
              {ask?.cancelLabel || t("common.cancel")}
            </button>
            <button
              type="button"
              autoFocus={!need}
              disabled={!ready}
              onClick={() => close(true)}
              className={`rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 ${ask?.danger ? "bg-rose-600 hover:bg-rose-700" : "bg-indigo-600 hover:bg-indigo-700"}`}
            >
              {ask?.confirmLabel}
            </button>
          </>
        }
      >
        {ask?.body && <p>{ask.body}</p>}
        {need && (
          <label className="mt-3 block text-sm font-medium text-slate-700">
            {need.label}
            <input
              autoFocus
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              className="mt-1 w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-200"
            />
          </label>
        )}
      </Dialog>
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  return useContext(ConfirmContext);
}

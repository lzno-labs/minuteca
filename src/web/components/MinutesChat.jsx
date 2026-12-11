import { useEffect, useRef, useState } from "react";
import { Loader2, MessagesSquare, SendHorizontal, Sparkles, Undo2 } from "lucide-react";
import { turnAction } from "../lib/versions";
import { useI18n } from "../i18n";
import LlmChoice from "./LlmChoice";

const field =
  "w-full resize-none rounded-xl border border-slate-300 bg-surface p-3 text-sm leading-relaxed text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200";
const link = "mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline disabled:opacity-50";

/**
 * Asking for changes to the minutes as a conversation (docs/design/minutes-chat.md): the person's
 * requests on the right, the model's replies on the left, named by provider. Replies are plain
 * text, never Markdown. A request applies to the version on screen; `onSend` resolves true once
 * it is answered.
 */
export default function MinutesChat({ me, turns, versions, shownId, provider, onProviderChange, pending, working, canAsk, error, onSend, onView, onUndo, onOpenSettings }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const log = useRef(null);
  const name = provider ? t(`llmProviders.${provider}.name`) : "";
  const newVersion = me.llm?.newVersion !== false;

  // The newest turn stays in sight.
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns.length, pending]);

  const send = async () => {
    const text = draft.trim();
    if (!text || working) return;
    setDraft("");
    if (!(await onSend(text))) setDraft(text);
  };

  const bubble = "max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed";
  const mine = (text, part) => (
    <div className="flex justify-end">
      <div className={`${bubble} rounded-br-md bg-indigo-50 text-slate-800 ring-1 ring-indigo-100`}>
        {part && <span className="block text-xs font-medium text-indigo-700">{t("minutes.chat.about", { part })}</span>}
        <p className="whitespace-pre-wrap break-words">{text}</p>
      </div>
    </div>
  );
  const theirs = (providerId, body) => (
    <div className="flex justify-start">
      <div className={`${bubble} rounded-bl-md bg-slate-100 text-slate-800`}>
        <span className="flex items-center gap-1 text-xs font-medium text-slate-500">
          <Sparkles className="h-3 w-3" /> {t(`llmProviders.${providerId}.name`)}
        </span>
        {body}
      </div>
    </div>
  );

  return (
    <section className="space-y-3 rounded-2xl border border-slate-200 bg-surface p-4 shadow-sm" aria-labelledby="minutes-chat-title">
      <h3 id="minutes-chat-title" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <MessagesSquare className="h-4 w-4 text-indigo-600" /> {t("minutes.askAllTitle")}
      </h3>
      {turns.length === 0 && !pending && <p className="text-xs text-slate-500">{t("minutes.askAllHint")}</p>}

      {(turns.length > 0 || pending) && (
        <ol ref={log} role="log" aria-label={t("minutes.chat.label")} className="max-h-[28rem] space-y-3 overflow-y-auto overscroll-contain pr-1">
          {turns.map((turn, i) => {
            const action = turnAction(turn, versions, shownId, i === turns.length - 1);
            return (
              <li key={turn.id} className="space-y-2">
                {mine(turn.request, turn.part)}
                {theirs(
                  turn.provider,
                  <>
                    <p className="whitespace-pre-wrap break-words">{turn.reply}</p>
                    {action === "view" && (
                      <button type="button" onClick={() => onView(turn.resultId)} disabled={working} className={link}>
                        {t("minutes.chat.view")}
                      </button>
                    )}
                    {action === "shown" && <span className="mt-1.5 block text-xs text-slate-500">{t("minutes.chat.shown")}</span>}
                    {action === "gone" && <span className="mt-1.5 block text-xs text-slate-500">{t("minutes.chat.gone")}</span>}
                    {action === "undo" && (
                      <button type="button" onClick={() => onUndo(turn.resultId)} disabled={working} className={link}>
                        <Undo2 className="h-3.5 w-3.5" /> {t("minutes.chat.undo")}
                      </button>
                    )}
                  </>,
                )}
              </li>
            );
          })}
          {pending && (
            <li className="space-y-2" aria-live="polite">
              {mine(pending.text, pending.part)}
              {theirs(
                pending.provider,
                <p className="flex items-center gap-2 text-slate-600" role="status">
                  <Loader2 className="h-4 w-4 animate-spin" /> {t("minutes.revising", { provider: t(`llmProviders.${pending.provider}.name`) })}
                </p>,
              )}
            </li>
          )}
        </ol>
      )}

      {error && <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}

      {canAsk && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends; Shift+Enter (or a composing keyboard) makes a new line.
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            rows={2}
            maxLength={2000}
            placeholder={t("minutes.askAllPlaceholder")}
            aria-label={t("minutes.askAllTitle")}
            className={field}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" disabled={!draft.trim() || working} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
              <SendHorizontal className="h-4 w-4" /> {t("minutes.apply", { provider: name })}
            </button>
            <LlmChoice me={me} value={provider} onChange={onProviderChange} disabled={working} />
            <span className="hidden text-xs text-slate-400 sm:inline">{t("minutes.chat.enterHint")}</span>
          </div>
        </form>
      )}
      <p className="text-xs text-slate-500">
        {newVersion ? t("minutes.chat.newVersionNote", { keep: me.llm?.keep ?? 10 }) : t("minutes.chat.inPlaceNote")}{" "}
        <button type="button" onClick={onOpenSettings} className="font-medium text-indigo-700 hover:underline">
          {t("minutes.chat.settings")}
        </button>
      </p>
    </section>
  );
}

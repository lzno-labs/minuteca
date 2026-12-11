/**
 * Versions of the minutes as the app names them (docs/design/minutes-chat.md). The list comes
 * newest first, so the newest of 7 is "version 7 of 7".
 */

/** How a version came to be: written by a model, changed on request, or edited by hand. */
export function versionKind(v) {
  return v.revisedWith ? "revised" : v.edited ? "edited" : "made";
}

/** Up to this many versions show as tabs; more become a compact selector. */
export const MAX_VERSION_TABS = 3;

/**
 * "Versión 7 de 7 · ajustada a tu pedido, 11 dic, 10:42", for the version at `index` of a newest
 * first list. `when` formats a date for the screen.
 */
export function versionLabel(versions, index, t, when) {
  const v = versions[index];
  const kind = versionKind(v);
  const detail =
    kind === "made"
      ? t("minutes.versionMade", { provider: t(`llmProviders.${v.provider}.name`), date: when(v.createdAt) })
      : t(kind === "revised" ? "minutes.versionRevised" : "minutes.versionEdited", { date: when(v.updatedAt) });
  return t("minutes.versionLabel", { n: versions.length - index, total: versions.length, detail });
}

/**
 * What a turn of the conversation offers about the version it made or changed: "view" it (kept
 * and not on screen), "shown" (on screen), "gone" (no longer kept), or nothing (an answer only).
 * "undo" is offered for the last turn that changed a version in place, while nothing changed it since.
 */
export function turnAction(turn, versions, shownId, isLast) {
  if (turn.resultId == null) return null;
  const v = versions.find((x) => x.id === turn.resultId);
  if (!v) return "gone";
  const inPlace = turn.resultId === turn.minutesId;
  if (inPlace && isLast && v.canUndo && Date.parse(v.updatedAt) <= Date.parse(turn.createdAt)) return "undo";
  return v.id === shownId ? "shown" : "view";
}

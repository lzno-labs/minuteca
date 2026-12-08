/**
 * Minutes as a PDF document, made in the browser with pdfmake (MIT) and its Roboto font, which
 * covers accents, ñ and other alphabets. The library (about 1.7 MB) loads only when someone asks
 * for a PDF, and is left out of the offline cache. Nothing leaves the person's device.
 */
import { downloadBlob } from "./browser";
import { inlineRuns, parseMarkdown } from "./markdown";

const COLORS = { text: "#1e293b", heading: "#0f172a", muted: "#64748b", rule: "#cbd5e1" };

/** Letter where it is the usual paper (the Americas, our first markets), A4 elsewhere. */
const LETTER = new Set(["US", "CA", "MX", "CR", "GT", "SV", "HN", "NI", "PA", "CO", "VE", "CL", "PR", "DO", "PH"]);
export function pageSizeFor(locale) {
  const region = String(locale || "").split("-")[1]?.toUpperCase();
  return !region || LETTER.has(region) ? "LETTER" : "A4";
}

const runs = (text) => inlineRuns(text).map((r) => ({ text: r.text, ...(r.bold ? { bold: true } : {}), ...(r.italic ? { italics: true } : {}) }));

/** Flat list items with depths to pdfmake's nested lists. */
function nest(items, ordered, from = 0, depth = 0) {
  const out = [];
  let i = from;
  while (i < items.length && items[i].depth >= depth) {
    if (items[i].depth > depth) {
      // Deeper items without a parent at this level hang under the previous one, or stand alone.
      const [children, next] = nest(items, ordered, i, items[i].depth);
      const list = ordered ? { ol: children } : { ul: children };
      if (out.length) out[out.length - 1] = { stack: [out[out.length - 1], list] };
      else out.push(list);
      i = next;
    } else {
      out.push({ text: runs(items[i].text) });
      i++;
    }
  }
  return [out, i];
}

/**
 * The document for a minutes text. note: the AI label shown in the app ("Redactada con IA..."),
 * printed at the end and on every page, so the PDF never loses it.
 */
export function minutesPdf(markdown, { title = "", note = "", locale = "" } = {}) {
  const content = parseMarkdown(markdown).map((b) => {
    if (b.type === "heading") return { text: runs(b.text), style: b.level === 1 ? "title" : b.level === 2 ? "h2" : "h3" };
    if (b.type === "list") {
      const [items] = nest(b.items, b.ordered);
      return { [b.ordered ? "ol" : "ul"]: items, style: "list" };
    }
    if (b.type === "rule") return { canvas: [{ type: "line", x1: 0, y1: 0, x2: 500, y2: 0, lineWidth: 0.5, lineColor: COLORS.rule }], margin: [0, 6, 0, 10] };
    return { text: runs(b.text), style: "p" };
  });
  if (note) content.push({ text: note, style: "note" });
  return {
    info: { title, creator: "minuteca", producer: "minuteca" },
    pageSize: pageSizeFor(locale),
    pageMargins: [56, 56, 56, 64],
    content,
    footer: (page, pages) => ({
      columns: [
        { text: note, width: "*" },
        { text: `${page} / ${pages}`, width: "auto", alignment: "right" },
      ],
      margin: [56, 24, 56, 0],
      fontSize: 7.5,
      color: COLORS.muted,
    }),
    defaultStyle: { font: "Roboto", fontSize: 10.5, lineHeight: 1.3, color: COLORS.text },
    styles: {
      title: { fontSize: 18, bold: true, color: COLORS.heading, margin: [0, 0, 0, 12] },
      h2: { fontSize: 13, bold: true, color: COLORS.heading, margin: [0, 12, 0, 4] },
      h3: { fontSize: 11.5, bold: true, color: COLORS.heading, margin: [0, 8, 0, 3] },
      p: { margin: [0, 0, 0, 6] },
      list: { margin: [0, 0, 0, 6] },
      note: { fontSize: 8.5, italics: true, color: COLORS.muted, margin: [0, 18, 0, 0] },
    },
  };
}

/** Builds the PDF in the browser and saves it. */
export async function downloadMinutesPdf(markdown, options, filename) {
  const [{ default: pdfMake }, { default: vfs }] = await Promise.all([import("pdfmake/build/pdfmake"), import("pdfmake/build/vfs_fonts")]);
  pdfMake.addVirtualFileSystem(vfs);
  const blob = await pdfMake.createPdf(minutesPdf(markdown, options)).getBlob();
  downloadBlob(blob, filename);
}

/**
 * Small, safe Markdown renderer for minutes: headings, lists, bold, italics and paragraphs, built
 * as React elements (no HTML strings, so nothing a model writes can run in the page). The same
 * parse feeds the PDF (lib/pdf.js), so the screen and the file always agree.
 */
import { Fragment } from "react";

/** **bold** and *italic* / _italic_ as runs; everything else is plain text. */
export function inlineRuns(text) {
  const runs = [];
  const re = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index) });
    const token = m[0];
    runs.push(token.startsWith("**") ? { text: token.slice(2, -2), bold: true } : { text: token.slice(1, -1), italic: true });
    last = m.index + token.length;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs;
}

/**
 * The blocks of a Markdown text: { type: "heading", level, text } | { type: "paragraph", text }
 * | { type: "list", ordered, items: [{ text, depth }] } | { type: "rule" }.
 */
export function parseMarkdown(source) {
  const lines = String(source || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let list = null;
  let para = [];
  const flushPara = () => {
    if (para.length) out.push({ type: "paragraph", text: para.join(" ") });
    para = [];
  };
  const flushList = () => {
    if (list) out.push(list);
    list = null;
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const bullet = /^(\s*)[-*•]\s+(.*)$/.exec(line);
    const numbered = /^(\s*)\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if (heading) {
      flushPara();
      flushList();
      out.push({ type: "heading", level: heading[1].length, text: heading[2] });
    } else if (bullet || numbered) {
      flushPara();
      const m = bullet || numbered;
      const ordered = Boolean(numbered);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { type: "list", ordered, items: [] };
      }
      list.items.push({ text: m[2], depth: Math.min(3, Math.floor(m[1].length / 2)) });
    } else if (/^[-*_]{3,}$/.test(line.trim())) {
      flushPara();
      flushList();
      out.push({ type: "rule" });
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return out;
}

function inline(text, key) {
  return inlineRuns(text).map((r, i) => {
    if (r.bold) return <strong key={`${key}-${i}`}>{r.text}</strong>;
    if (r.italic) return <em key={`${key}-${i}`}>{r.text}</em>;
    return r.text;
  });
}

export function renderMarkdown(source) {
  return (
    <Fragment>
      {parseMarkdown(source).map((b, n) => {
        if (b.type === "heading") {
          const Tag = b.level === 1 ? "h2" : b.level === 2 ? "h3" : "h4";
          return <Tag key={`h${n}`}>{inline(b.text, `h${n}`)}</Tag>;
        }
        if (b.type === "list") {
          const Tag = b.ordered ? "ol" : "ul";
          return (
            <Tag key={`l${n}`} className={b.ordered ? "list-decimal" : "list-disc"}>
              {b.items.map((it, i) => (
                <li key={i} style={{ marginLeft: `${it.depth * 1.25}rem` }}>
                  {inline(it.text, `l${n}-${i}`)}
                </li>
              ))}
            </Tag>
          );
        }
        if (b.type === "rule") return <hr key={`r${n}`} />;
        return <p key={`p${n}`}>{inline(b.text, `p${n}`)}</p>;
      })}
    </Fragment>
  );
}

/** Plain text version (for .txt downloads and sharing to apps that do not read Markdown). */
export function markdownToText(source) {
  return String(source || "")
    .replace(/^#{1,4}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|\s)[*_]([^*_\s][^*_]*)[*_]/g, "$1$2")
    .replace(/^(\s*)[*•]\s+/gm, "$1- ");
}

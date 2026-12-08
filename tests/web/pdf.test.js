import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { inlineRuns, parseMarkdown } from "../../src/web/lib/markdown";
import { minutesPdf, pageSizeFor } from "../../src/web/lib/pdf";

const MINUTES = `# Minuta: Comité de presupuesto

## Resumen
Se revisó la ejecución del **72 %** y el informe de *Proveeduría*.

## Acuerdos
- Comprar con la cotización más baja.
  - Antes del 30 de noviembre.
- Luis confirma los talleres.

---

## Pendientes
1. Ana presenta el informe el viernes.
2. Año nuevo: ñandú, acción, ¿cuándo?`;

describe("minutes as Markdown blocks", () => {
  it("reads headings, paragraphs, nested and numbered lists, rules and inline styles", () => {
    const blocks = parseMarkdown(MINUTES);
    expect(blocks.map((b) => b.type)).toEqual(["heading", "heading", "paragraph", "heading", "list", "rule", "heading", "list"]);
    expect(blocks[4]).toMatchObject({ ordered: false, items: [{ depth: 0 }, { depth: 1 }, { depth: 0 }] });
    expect(blocks[7]).toMatchObject({ ordered: true });
    expect(inlineRuns("la **ejecución** de *Proveeduría*")).toEqual([{ text: "la " }, { text: "ejecución", bold: true }, { text: " de " }, { text: "Proveeduría", italic: true }]);
  });
});

describe("minutes as PDF", () => {
  const note = "Redactada con IA (Claude, claude-opus-5-5) el 8 dic. Revísala antes de enviarla.";

  it("keeps the structure, nests lists, and carries the AI note at the end and on every page", () => {
    const doc = minutesPdf(MINUTES, { title: "Comité", note, locale: "es-CR" });
    expect(doc.info.title).toBe("Comité");
    expect(doc.content[0]).toMatchObject({ style: "title" });
    expect(doc.content[2].text).toEqual([{ text: "Se revisó la ejecución del " }, { text: "72 %", bold: true }, { text: " y el informe de " }, { text: "Proveeduría", italics: true }, { text: "." }]);
    const list = doc.content[4].ul;
    expect(list).toHaveLength(2);
    expect(list[0].stack[1].ul[0].text[0].text).toBe("Antes del 30 de noviembre.");
    expect(doc.content.at(-1)).toMatchObject({ text: note, style: "note" });
    expect(JSON.stringify(doc.footer(2, 3))).toContain("2 / 3");
    expect(JSON.stringify(doc.footer(1, 3))).toContain("Redactada con IA");
  });

  it("uses Letter in the Americas and A4 elsewhere", () => {
    expect(pageSizeFor("es-CR")).toBe("LETTER");
    expect(pageSizeFor("es")).toBe("LETTER");
    expect(pageSizeFor("es-ES")).toBe("A4");
  });

  it("makes a real PDF with Spanish text", async () => {
    const { default: pdfMake } = await import("pdfmake/build/pdfmake");
    const { default: vfs } = await import("pdfmake/build/vfs_fonts");
    pdfMake.addVirtualFileSystem(vfs);
    const buffer = Buffer.from(await pdfMake.createPdf(minutesPdf(MINUTES, { title: "Comité", note, locale: "es-CR" })).getBuffer());
    expect(buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(buffer.length).toBeGreaterThan(5_000);
    if (process.env.MINUTECA_PDF_OUT) writeFileSync(process.env.MINUTECA_PDF_OUT, buffer);
  }, 30_000);
});

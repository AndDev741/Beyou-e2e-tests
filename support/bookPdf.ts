/**
 * A small book as a real PDF, written byte by byte so the suite needs no PDF library and checks
 * in no binary.
 *
 * Every page carries selectable text in Helvetica (one of the 14 fonts every reader has), so
 * pdf.js draws a text layer to select from and PDFBox on the server extracts the same words into
 * chunks. Each chapter is a bookmark pointing at its page, which gives the reader an outline.
 */

export type BookPage = { chapter?: string; lines: string[] };

/** The default book: one chapter per page, with sentences specs can find and select. */
export const BOOK_PAGES: BookPage[] = [
  {
    chapter: "Chapter 1. Reliable systems",
    lines: [
      "A reliable system keeps working when things go wrong.",
      "Faults are not the same as failures.",
      "Hardware faults are random and mostly independent.",
    ],
  },
  {
    chapter: "Chapter 2. Replication",
    lines: [
      "Replication keeps a copy of the same data on several machines.",
      "A leader accepts writes and followers apply them in the same order.",
      "Asynchronous followers can fall behind the leader.",
    ],
  },
  {
    chapter: "Chapter 3. Partitioning",
    lines: [
      "Partitioning splits a large dataset into smaller pieces.",
      "Each record belongs to exactly one partition.",
      "A skewed key puts too much load on one partition.",
    ],
  },
];

const escape = (text: string) => text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

export function bookPdf(pages: BookPage[] = BOOK_PAGES): Buffer {
  const objects: string[] = [];
  // Object numbers are fixed up front: 1 catalog, 2 pages, 3 font, 4 outlines, then for each page
  // a page object and its content stream, then one outline item per chapter.
  const pageObj = (i: number) => 5 + i * 2;
  const contentObj = (i: number) => 6 + i * 2;
  const chapters = pages.map((p, i) => ({ title: p.chapter, page: i })).filter((c) => c.title);
  const outlineObj = (k: number) => 5 + pages.length * 2 + k;

  objects[1] = `<< /Type /Catalog /Pages 2 0 R${chapters.length ? " /Outlines 4 0 R /PageMode /UseOutlines" : ""} >>`;
  objects[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = chapters.length
    ? `<< /Type /Outlines /First ${outlineObj(0)} 0 R /Last ${outlineObj(chapters.length - 1)} 0 R /Count ${chapters.length} >>`
    : "<< /Type /Outlines /Count 0 >>";

  pages.forEach((page, i) => {
    const lines = page.chapter ? [page.chapter, "", ...page.lines] : page.lines;
    const body = ["BT", "/F1 14 Tf", "72 720 Td", "22 TL"];
    for (const line of lines) body.push(line ? `(${escape(line)}) Tj T*` : "T*");
    body.push("ET");
    const stream = body.join("\n");
    objects[pageObj(i)] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObj(i)} 0 R >>`;
    objects[contentObj(i)] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
  });

  chapters.forEach((chapter, k) => {
    const links = [
      "/Parent 4 0 R",
      k > 0 ? `/Prev ${outlineObj(k - 1)} 0 R` : "",
      k < chapters.length - 1 ? `/Next ${outlineObj(k + 1)} 0 R` : "",
    ].filter(Boolean).join(" ");
    objects[outlineObj(k)] = `<< /Title (${escape(chapter.title!)}) ${links} /Dest [${pageObj(chapter.page)} 0 R /Fit] >>`;
  });

  let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  for (let n = 1; n < objects.length; n++) {
    offsets[n] = Buffer.byteLength(out, "latin1");
    out += `${n} 0 obj\n${objects[n]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objects.length; n++) out += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

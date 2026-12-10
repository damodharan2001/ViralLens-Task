import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import mammoth from "mammoth";
import { parse as parseHtml, type HTMLElement } from "node-html-parser";
import { type Block, type ParsedDocument, type ParsedPage, UserFacingError } from "./types.js";

export const SUPPORTED_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
} as const;
export type FileKind = keyof typeof SUPPORTED_TYPES;

/**
 * Decide the file type from its bytes, not the name or the browser's MIME
 * claim (both are user-controlled).
 */
export function detectKind(buf: Buffer, filename: string): FileKind | null {
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  const ext = filename.toLowerCase().split(".").pop();
  if (buf[0] === 0x50 && buf[1] === 0x4b && ext === "docx") return "docx"; // zip
  if ((ext === "txt" || ext === "md") && isProbablyText(buf)) return ext;
  return null;
}

function isProbablyText(buf: Buffer): boolean {
  const sample = buf.subarray(0, 4096);
  if (sample.includes(0)) return false;
  // Reject if decoding produces lots of replacement chars (binary).
  const s = sample.toString("utf8");
  const bad = (s.match(/�/g) ?? []).length;
  return bad / Math.max(1, s.length) < 0.01;
}

export type PageProgress = (done: number, total: number) => void;

export async function parseDocument(buf: Buffer, kind: FileKind, onPage?: PageProgress): Promise<ParsedDocument> {
  switch (kind) {
    case "pdf":
      return parsePdf(buf, onPage);
    case "docx":
      return parseDocx(buf);
    case "txt":
    case "md":
      return parseText(buf.toString("utf8"));
  }
}

// ---------------------------------------------------------------- PDF

type Item = { str: string; x: number; y: number; w: number; size: number };

export async function parsePdf(buf: Buffer, onPage?: PageProgress): Promise<ParsedDocument> {
  const task = getDocument({
    data: new Uint8Array(buf),
    // pdfjs 5 removed `isEvalSupported`: it no longer evaluates code from
    // fonts at all (the CVE-2024-4367 path). We also only extract text and
    // never render, so uploaded PDFs can't run code here.
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  let pdf;
  try {
    pdf = await task.promise;
  } catch (e) {
    await task.destroy();
    const name = (e as { name?: string }).name;
    if (name === "PasswordException") {
      throw new UserFacingError("This PDF is password-protected. Remove the password and upload it again.");
    }
    throw new UserFacingError("This file couldn't be read as a PDF. It may be damaged.");
  }

  const pages: ParsedPage[] = [];
  let totalChars = 0;
  try {
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const it of content.items) {
        if (!("str" in it) || !it.str.trim()) continue;
        const [a, b, , , x, y] = it.transform as number[];
        items.push({ str: it.str, x, y, w: it.width, size: Math.hypot(a, b) || 10 });
      }
      totalChars += items.reduce((n, i) => n + i.str.length, 0);
      pages.push({ page: p, blocks: layoutToBlocks(items) });
      page.cleanup();
      onPage?.(p, pdf.numPages);
    }
  } finally {
    await task.destroy();
  }

  // Scanned PDFs have pages but no text layer. Without OCR we'd index nothing
  // and later answer "not found" for everything, so fail loudly instead.
  // Threshold: under ~2 characters per page on average.
  if (totalChars < 2 * pdf.numPages) {
    throw new UserFacingError(
      "No text found in this PDF. It looks like a scanned image; text recognition (OCR) isn't supported yet.",
    );
  }
  return { pages, pageCount: pdf.numPages };
}

type Line = { y: number; size: number; cells: string[] };

/**
 * Rebuild reading order from positioned text: group items into lines by y,
 * then split each line into cells wherever there's a wide horizontal gap.
 * Consecutive multi-cell lines become a table.
 */
export function layoutToBlocks(items: Item[]): Block[] {
  if (!items.length) return [];

  // Group into lines (top to bottom). Items within ~40% of the font size of
  // each other vertically are on the same line.
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rawLines: Item[][] = [];
  for (const it of sorted) {
    const last = rawLines[rawLines.length - 1];
    if (last && Math.abs(last[0].y - it.y) <= Math.max(2, it.size * 0.4)) last.push(it);
    else rawLines.push([it]);
  }

  const lines: Line[] = rawLines.map((ln) => {
    ln.sort((a, b) => a.x - b.x);
    const size = median(ln.map((i) => i.size));
    const cells: string[] = [];
    let cur = ln[0].str;
    for (let i = 1; i < ln.length; i++) {
      const prev = ln[i - 1];
      const gap = ln[i].x - (prev.x + prev.w);
      if (gap > size * 1.5) {
        cells.push(cur);
        cur = ln[i].str;
      } else {
        const needsSpace = gap > size * 0.15 && !cur.endsWith(" ") && !ln[i].str.startsWith(" ");
        cur += (needsSpace ? " " : "") + ln[i].str;
      }
    }
    cells.push(cur);
    return { y: ln[0].y, size, cells: cells.map(clean).filter(Boolean) };
  });

  const blocks: Block[] = [];
  let para: string[] = [];
  let table: string[][] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ kind: "text", text: joinLines(para) });
    para = [];
  };
  const flushTable = () => {
    // A lone "row" is just a line with a gap in it (e.g. "Name:    Value").
    if (table.length >= 2) blocks.push({ kind: "table", rows: table });
    else if (table.length === 1) para.push(table[0].join(" "));
    table = [];
  };

  // Body text size = the most common line size; bigger lines are headings.
  const bodySize = median(lines.map((l) => l.size));

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const prev = lines[i - 1];
    const bigGap = prev && prev.y - ln.y > Math.max(prev.size, ln.size) * 1.9;
    const sizeChange = prev && Math.abs(prev.size - ln.size) > 0.5;
    if (ln.cells.length >= 2) {
      if (!table.length) flushPara();
      table.push(ln.cells);
    } else {
      flushTable();
      if (bigGap || sizeChange) flushPara();
      const text = ln.cells[0] ?? "";
      if (ln.size > bodySize * 1.15) {
        // Headings stand alone, marked so the chunker can split on them.
        flushPara();
        blocks.push({ kind: "text", text: `## ${text}` });
      } else {
        para.push(text);
      }
    }
  }
  flushTable();
  flushPara();
  return blocks;
}

/** Join wrapped lines, re-joining words hyphenated across a line break. */
function joinLines(lines: string[]): string {
  return lines.reduce((acc, l) => {
    if (!acc) return l;
    if (/[a-z]-$/.test(acc) && /^[a-z]/.test(l)) return acc.slice(0, -1) + l;
    return acc + " " + l;
  }, "");
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

// ---------------------------------------------------------------- DOCX

async function parseDocx(buf: Buffer): Promise<ParsedDocument> {
  let html: string;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer: buf }));
  } catch {
    throw new UserFacingError("This file couldn't be read as a Word document. It may be damaged.");
  }
  const root = parseHtml(html);
  const blocks: Block[] = [];
  for (const el of root.childNodes as HTMLElement[]) {
    const tag = el.tagName?.toLowerCase();
    if (!tag) continue;
    if (tag === "table") {
      const rows = el
        .querySelectorAll("tr")
        .map((tr) => tr.querySelectorAll("td,th").map((c) => clean(c.text)))
        .filter((r) => r.some(Boolean));
      if (rows.length) blocks.push({ kind: "table", rows });
    } else if (tag === "ul" || tag === "ol") {
      const items = el.querySelectorAll("li").map((li) => `- ${clean(li.text)}`);
      if (items.length) blocks.push({ kind: "text", text: items.join("\n") });
    } else {
      const text = clean(el.text);
      if (text) blocks.push({ kind: "text", text: /^h[1-6]$/.test(tag) ? `## ${text}` : text });
    }
  }
  if (!blocks.length) throw new UserFacingError("This document has no text in it.");
  return { pages: [{ page: null, blocks }], pageCount: null };
}

// ---------------------------------------------------------------- TXT / MD

function parseText(text: string): ParsedDocument {
  const blocks: Block[] = text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => ({ kind: "text", text: t }));
  if (!blocks.length) throw new UserFacingError("This file is empty.");
  return { pages: [{ page: null, blocks }], pageCount: null };
}

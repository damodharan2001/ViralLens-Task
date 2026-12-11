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

type Cell = { text: string; x0: number; x1: number };
type Line = { y: number; size: number; cells: Cell[] };
type Column = { x0: number; x1: number };

/**
 * Rebuild reading order from positioned text: group items into lines by y,
 * then split each line into cells wherever there's a wide horizontal gap.
 * Lines with several cells start a table; later lines join it while their
 * cells line up with its columns, so a cell that wraps onto several lines
 * (with its row label vertically centred, as in many real documents) stays
 * one row instead of breaking the table apart.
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
    const cells: Cell[] = [];
    let cur: Cell = { text: ln[0].str, x0: ln[0].x, x1: ln[0].x + ln[0].w };
    for (let i = 1; i < ln.length; i++) {
      const prev = ln[i - 1];
      const gap = ln[i].x - (prev.x + prev.w);
      if (gap > size * 1.5) {
        cells.push(cur);
        cur = { text: ln[i].str, x0: ln[i].x, x1: ln[i].x + ln[i].w };
      } else {
        const needsSpace = gap > size * 0.15 && !cur.text.endsWith(" ") && !ln[i].str.startsWith(" ");
        cur = { text: cur.text + (needsSpace ? " " : "") + ln[i].str, x0: cur.x0, x1: ln[i].x + ln[i].w };
      }
    }
    cells.push(cur);
    return {
      y: ln[0].y,
      size,
      cells: cells.map((c) => ({ ...c, text: clean(c.text) })).filter((c) => c.text),
    };
  }).filter((l) => l.cells.length);

  // Body text size = the most common line size; bigger lines are headings.
  const bodySize = median(lines.map((l) => l.size));
  const isHeading = (l: Line) => l.size > bodySize * 1.15 && l.cells.length === 1;

  const blocks: Block[] = [];
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ kind: "text", text: joinLines(para) });
    para = [];
  };

  // Table being built: rows of per-column text, and each column's x-span.
  let rows: string[][] = [];
  let columns: Column[] = [];
  let rowHasLabel = false; // current row already has text in the first column
  const flushTable = () => {
    const done = rows.map((r) => r.map((c) => clean(c)));
    // A lone "row" is just a line with a gap in it (e.g. "Name:    Value").
    if (done.length >= 2) blocks.push({ kind: "table", rows: done });
    else if (done.length === 1) para.push(done[0].filter(Boolean).join(" "));
    rows = [];
    columns = [];
  };

  /** Which column each cell belongs to, or null if the line doesn't fit the table. */
  const fitColumns = (l: Line): number[] | null => {
    const out: number[] = [];
    for (const c of l.cells) {
      let best = -1;
      let bestScore = -Infinity;
      columns.forEach((col, i) => {
        const overlap = Math.min(c.x1, col.x1) - Math.max(c.x0, col.x0);
        // Positive: overlapping width. Negative: distance between them.
        if (overlap > bestScore) {
          bestScore = overlap;
          best = i;
        }
      });
      if (best < 0 || bestScore < -l.size * 2) return null; // nowhere near a column
      // A cell stretching across another column is prose, not a cell.
      const spans = columns.filter((col) => Math.min(c.x1, col.x1) - Math.max(c.x0, col.x0) > l.size * 2).length;
      if (spans > 1) return null;
      out.push(best);
    }
    return new Set(out).size === out.length ? out : null;
  };

  const widen = (l: Line, cols: number[]) => {
    l.cells.forEach((c, i) => {
      const col = columns[cols[i]];
      col.x0 = Math.min(col.x0, c.x0);
      col.x1 = Math.max(col.x1, c.x1);
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const prev = lines[i - 1];
    const gap = prev ? prev.y - ln.y : 0;

    if (isHeading(ln)) {
      if (rows.length) flushTable();
      flushPara();
      const last = blocks[blocks.length - 1];
      // A heading wrapped over several lines stays one heading.
      if (prev && isHeading(prev) && Math.abs(prev.size - ln.size) < 0.5 && gap < ln.size * 2 && last?.kind === "text") {
        last.text += " " + ln.cells[0].text;
      } else {
        blocks.push({ kind: "text", text: `## ${ln.cells[0].text}` });
      }
      continue;
    }

    if (rows.length) {
      const cols = fitColumns(ln);
      if (cols) {
        const hasLabel = cols.includes(0);
        // New row after a clear vertical gap, or when a second label appears.
        // Otherwise the line continues the current row (a wrapped cell, or a
        // label centred between its cell's lines).
        const newRow = gap > ln.size * 1.5 || (hasLabel && rowHasLabel);
        if (newRow) {
          rows.push(columns.map(() => ""));
          rowHasLabel = false;
        }
        const row = rows[rows.length - 1];
        ln.cells.forEach((c, k) => {
          row[cols[k]] = row[cols[k]] ? `${row[cols[k]]} ${c.text}` : c.text;
        });
        rowHasLabel ||= hasLabel;
        widen(ln, cols);
        continue;
      }
      flushTable();
    }

    if (ln.cells.length >= 2) {
      // Start a table.
      flushPara();
      columns = ln.cells.map((c) => ({ x0: c.x0, x1: c.x1 }));
      rows = [ln.cells.map((c) => c.text)];
      rowHasLabel = true;
      continue;
    }

    const bigGap = prev && gap > Math.max(prev.size, ln.size) * 1.9;
    const sizeChange = prev && Math.abs(prev.size - ln.size) > 0.5;
    if (bigGap || sizeChange) flushPara();
    para.push(ln.cells[0].text);
  }
  if (rows.length) flushTable();
  flushPara();
  return blocks;
}

/**
 * Bump when parsing or chunking changes in a way that improves results:
 * re-uploading an identical file is then processed again instead of being
 * skipped as unchanged. History: 2 = multi-line table cells, wrapped titles.
 */
export const PARSER_VERSION = 2;

const BULLET = /^[●•▪◦‣∙·*-]\s+/;

/** Join wrapped lines, re-joining words hyphenated across a line break. Bullets stay on their own lines. */
function joinLines(lines: string[]): string {
  return lines.reduce((acc, l) => {
    if (!acc) return l.replace(BULLET, "- ");
    if (BULLET.test(l)) return acc + "\n" + l.replace(BULLET, "- ");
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

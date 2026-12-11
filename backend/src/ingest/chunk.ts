import type { ParsedDocument } from "./types.js";

export type Chunk = {
  index: number;
  pageStart: number | null;
  pageEnd: number | null;
  /** Shown to the model and in citations. Starts with its section heading. */
  content: string;
  /** What gets embedded: content plus document title for context. */
  embedText: string;
};

export const TARGET_CHARS = 1500;

/** The exact text embedded for a chunk. Re-indexing must use the same format. */
export const embedTextFor = (title: string, content: string) => `Document: ${title}\n${content}`;
const MIN_CHARS_BEFORE_SECTION_BREAK = 200;

/** One indivisible piece: a paragraph (or sentence group), or a group of table rows. */
type Unit = {
  page: number | null;
  section: string | null;
  text: string;
  /** Set for table units: the header to repeat if this unit starts a chunk. */
  tableHeader?: string;
};

export function chunkDocument(doc: ParsedDocument, title: string): Chunk[] {
  const units = toUnits(doc);
  const chunks: Chunk[] = [];
  let cur: Unit[] = [];
  let len = 0;

  const flush = () => {
    if (!cur.length) return;
    const parts: string[] = [];
    let lastHeader: string | undefined;
    let lastSection: string | null = null;
    for (const u of cur) {
      // Write each section's heading where that section starts in this chunk
      // (short sections can share a chunk; each keeps its own heading).
      if (u.section && u.section !== lastSection) {
        parts.push(u.section);
        lastHeader = undefined;
      }
      lastSection = u.section;
      // Table units already include their header; avoid duplicating it when
      // consecutive units come from the same table.
      if (u.tableHeader && u.tableHeader === lastHeader) {
        parts.push(u.text.slice(u.tableHeader.length + 1));
      } else {
        parts.push(u.text);
      }
      lastHeader = u.tableHeader;
    }
    const content = joinParts(parts);
    const pages = cur.map((u) => u.page).filter((p): p is number => p !== null);
    chunks.push({
      index: chunks.length,
      pageStart: pages.length ? Math.min(...pages) : null,
      pageEnd: pages.length ? Math.max(...pages) : null,
      content,
      embedText: embedTextFor(title, content),
    });
    cur = [];
    len = 0;
  };

  for (const u of units) {
    const sectionChanged = cur.length > 0 && u.section !== cur[cur.length - 1].section;
    if (
      (sectionChanged && len >= MIN_CHARS_BEFORE_SECTION_BREAK) ||
      (len > 0 && len + u.text.length > TARGET_CHARS)
    ) {
      flush();
    }
    cur.push(u);
    len += u.text.length;
  }
  flush();
  return chunks;
}

/** Table rows and table header lines are joined with single newlines; other parts with blank lines. */
function joinParts(parts: string[]): string {
  let out = "";
  for (const p of parts) {
    if (!out) out = p;
    else if (p.startsWith("|") && /\|\s*$/.test(out)) out += "\n" + p;
    else out += "\n\n" + p;
  }
  return out;
}

function toUnits(doc: ParsedDocument): Unit[] {
  const units: Unit[] = [];
  let section: string | null = null;
  // The last table seen, to carry its header onto a continuation page.
  let lastTable: { header: string[]; page: number | null } | null = null;

  for (const page of doc.pages) {
    page.blocks.forEach((block, bi) => {
      if (block.kind === "text") {
        lastTable = null;
        if (block.text.startsWith("## ")) {
          // A heading directly followed by another (a title, then "1. Intro")
          // would otherwise be lost: keep both as the section label.
          const lastUnit = units[units.length - 1];
          const sectionHasText = lastUnit !== undefined && lastUnit.section === section;
          section = section && !sectionHasText ? `${section}\n${block.text}` : block.text;
          return;
        }
        for (const piece of splitLongText(block.text, TARGET_CHARS)) {
          units.push({ page: page.page, section, text: piece });
        }
        return;
      }

      // Table.
      let rows = block.rows;
      let header = rows[0];
      const continues =
        bi === 0 &&
        lastTable !== null &&
        lastTable.page !== page.page &&
        lastTable.header.length === header.length;
      if (continues) {
        const prevHeader = lastTable!.header;
        if (!sameRow(prevHeader, header)) {
          // Header not repeated on this page: the first row is data.
          rows = [prevHeader, ...rows];
        }
        header = prevHeader;
      }
      lastTable = { header, page: page.page };

      const headerText = mdRow(header) + "\n" + mdRow(header.map(() => "---"));
      const width = header.length;
      let group: string[] = [];
      let groupLen = headerText.length;
      const flushGroup = () => {
        if (!group.length) return;
        units.push({
          page: page.page,
          section,
          text: headerText + "\n" + group.join("\n"),
          tableHeader: headerText,
        });
        group = [];
        groupLen = headerText.length;
      };
      for (const r of rows.slice(1)) {
        const line = mdRow(padRow(r, width));
        if (groupLen + line.length > TARGET_CHARS) flushGroup();
        group.push(line);
        groupLen += line.length + 1;
      }
      flushGroup();
    });
  }
  return units;
}

const mdRow = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`;
const sameRow = (a: string[], b: string[]) => a.length === b.length && a.every((c, i) => c === b[i]);

/** Rows with fewer cells than the header (merged/empty cells) are padded so columns line up. */
function padRow(r: string[], width: number): string[] {
  if (r.length >= width) return r;
  return [...r, ...Array(width - r.length).fill("")];
}

/** Split text longer than max at sentence boundaries (or hard-cut a giant sentence). */
export function splitLongText(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length > max) {
      out.push(cur.trim());
      cur = "";
    }
    if (s.length > max) {
      for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max).trim());
    } else {
      cur += s;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { chunkDocument, splitLongText, TARGET_CHARS } from "../src/ingest/chunk.js";
import { parsePdf } from "../src/ingest/parse.js";
import { UserFacingError, type ParsedDocument } from "../src/ingest/types.js";

const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url));

describe("PDF parsing", () => {
  it("keeps table rows and columns together", async () => {
    const doc = await parsePdf(await fixture("leave-policy-v1.pdf"));
    expect(doc.pageCount).toBe(3);
    const tables = doc.pages[0].blocks.filter((b) => b.kind === "table");
    expect(tables).toHaveLength(1);
    expect(tables[0]).toMatchObject({
      rows: [
        ["Years of service", "Annual leave (days)", "Sick leave (days)", "Carry over"],
        ["0-2", "18", "10", "5 days"],
        ["3-5", "21", "12", "5 days"],
        ["6-10", "24", "12", "8 days"],
        ["10+", "26", "15", "10 days"],
      ],
    });
  });

  it("separates headings from body text", async () => {
    const doc = await parsePdf(await fixture("leave-policy-v1.pdf"));
    const texts = doc.pages[0].blocks.flatMap((b) => (b.kind === "text" ? [b.text] : []));
    expect(texts).toContain("## 2. Annual leave entitlement");
  });

  it("rejects a scanned PDF with no text layer, with a message for the user", async () => {
    await expect(parsePdf(await fixture("scanned.pdf"))).rejects.toThrow(UserFacingError);
    await expect(parsePdf(await fixture("scanned.pdf"))).rejects.toThrow(/scanned/);
  });

  it("rejects bytes that aren't a PDF", async () => {
    await expect(parsePdf(Buffer.from("%PDF-1.7 garbage"))).rejects.toThrow(UserFacingError);
  });
});

describe("chunking", () => {
  it("puts the annual-leave table in one chunk, with its header and page", async () => {
    const chunks = chunkDocument(await parsePdf(await fixture("leave-policy-v1.pdf")), "Leave policy");
    const hit = chunks.filter((c) => c.content.includes("| 3-5 | 21 | 12 | 5 days |"));
    expect(hit).toHaveLength(1);
    expect(hit[0].content).toContain("| Years of service | Annual leave (days) | Sick leave (days) | Carry over |");
    expect(hit[0].content).toContain("## 2. Annual leave entitlement");
    expect(hit[0].pageStart).toBe(1);
  });

  it("includes every row of a multi-page table exactly once, each chunk with the header", async () => {
    const chunks = chunkDocument(await parsePdf(await fixture("leave-policy-v1.pdf")), "Leave policy");
    for (let i = 1; i <= 48; i++) {
      const re = new RegExp(`\\| Holiday ${i} \\|`);
      const containing = chunks.filter((c) => re.test(c.content));
      expect(containing, `Holiday ${i}`).toHaveLength(1);
      expect(containing[0].content).toContain("| Office | Holiday | Date |");
    }
    const holidayChunks = chunks.filter((c) => c.content.includes("| Holiday "));
    expect(holidayChunks.some((c) => c.pageStart === 3 || c.pageEnd === 3)).toBe(true);
  });

  it("carries a table header onto the next page when the PDF doesn't repeat it", () => {
    const doc: ParsedDocument = {
      pageCount: 2,
      pages: [
        { page: 1, blocks: [{ kind: "table", rows: [["Plan", "Price"], ["Basic", "$10"]] }] },
        { page: 2, blocks: [{ kind: "table", rows: [["Pro", "$25"], ["Team", "$60"]] }] },
      ],
    };
    const chunks = chunkDocument(doc, "Pricing");
    const all = chunks.map((c) => c.content).join("\n");
    expect(all).toContain("| Pro | $25 |");
    // The "Pro" row must not be mistaken for a header.
    const proChunk = chunks.find((c) => c.content.includes("| Pro | $25 |"))!;
    expect(proChunk.content).toContain("| Plan | Price |");
    expect(proChunk.content).not.toContain("| Pro | $25 |\n| --- |");
  });

  it("starts a new chunk at a new section and labels chunks with their section", async () => {
    const chunks = chunkDocument(await parsePdf(await fixture("leave-policy-v1.pdf")), "Leave policy");
    const parental = chunks.find((c) => c.content.includes("Primary carers receive 16 weeks"))!;
    expect(parental.content.startsWith("## 3. Parental leave")).toBe(true);
    expect(parental.content).not.toContain("Years of service");
  });

  it("keeps every section heading, even when short sections share a chunk", async () => {
    const chunks = chunkDocument(await parsePdf(await fixture("leave-policy-v1.pdf")), "Leave policy");
    const all = chunks.map((c) => c.content).join("\n");
    for (const h of ["## 1. Purpose", "## 2. Annual leave entitlement", "## 3. Parental leave", "## 4. Regional public holidays", "## 5. Contact"]) {
      expect(all, h).toContain(h);
    }
  });

  it("puts text under its own section heading, not the previous section's", async () => {
    const chunks = chunkDocument(await parsePdf(await fixture("leave-policy-v1.pdf")), "Leave policy");
    for (const [text, heading] of [
      ["Public holidays observed per office", "## 4. Regional public holidays"],
      ["This section explains how the policy applies", "## 1. Purpose"],
    ]) {
      const c = chunks.find((c) => c.content.includes(text))!;
      const before = c.content.slice(0, c.content.indexOf(text));
      const lastHeading = before.match(/## [^\n]+/g)?.pop();
      expect(lastHeading, text).toBe(heading);
    }
  });

  it("keeps chunks near the target size and puts the title in the embedded text", async () => {
    const chunks = chunkDocument(await parsePdf(await fixture("leave-policy-v1.pdf")), "Leave policy");
    for (const c of chunks) {
      expect(c.content.length).toBeLessThan(TARGET_CHARS + 300);
      expect(c.embedText.startsWith("Document: Leave policy\n")).toBe(true);
    }
    expect(chunks.map((c) => c.index)).toEqual(chunks.map((_, i) => i));
  });

  it("splits a very long paragraph at sentence boundaries", () => {
    const text = Array.from({ length: 100 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
    const parts = splitLongText(text, 300);
    expect(parts.length).toBeGreaterThan(5);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(300);
      expect(p.endsWith(".")).toBe(true);
    }
    expect(parts.join(" ")).toBe(text);
  });
});

describe("real-world layout: wrapped title, table with multi-line cells", () => {
  it("keeps a title wrapped over two lines as one heading", async () => {
    const doc = await parsePdf(await fixture("wrapped-table.pdf"));
    const texts = doc.pages[0].blocks.flatMap((b) => (b.kind === "text" ? [b.text] : []));
    expect(texts[0]).toBe("## Project Brief: Build A Document Assistant");
  });

  it("rebuilds rows whose cell wraps, with the label centred between its lines", async () => {
    const doc = await parsePdf(await fixture("wrapped-table.pdf"));
    const tables = doc.pages[0].blocks.filter((b) => b.kind === "table");
    expect(tables).toHaveLength(1);
    expect(tables[0]).toMatchObject({
      rows: [
        ["Item", "Details"],
        ["Deadline", "48 hours from receiving this brief"],
        ["Stack", "TypeScript throughout: a Next.js and Tailwind CSS frontend, an Express backend. Everything else is your choice"],
        ["AI tools", "Expected. Use any assistant you like"],
      ],
    });
  });

  it("text after the table is not swallowed into it", async () => {
    const doc = await parsePdf(await fixture("wrapped-table.pdf"));
    const texts = doc.pages[0].blocks.flatMap((b) => (b.kind === "text" ? [b.text] : []));
    expect(texts).toContain("## The problem");
    expect(texts).toContain("People keep important information in documents.");
  });
});

describe("headings with nothing between them", () => {
  it("keeps a document title that is directly followed by a section heading", () => {
    const doc: ParsedDocument = {
      pageCount: 1,
      pages: [{ page: 1, blocks: [
        { kind: "text", text: "## Employee Handbook" },
        { kind: "text", text: "## 1. Introduction" },
        { kind: "text", text: "Welcome to the company." },
      ] }],
    };
    expect(chunkDocument(doc, "Handbook")[0].content).toBe("## Employee Handbook\n## 1. Introduction\n\nWelcome to the company.");
  });
});

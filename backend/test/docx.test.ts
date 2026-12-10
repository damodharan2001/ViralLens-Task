import { describe, expect, it } from "vitest";
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow } from "docx";
import { detectKind, parseDocument } from "../src/ingest/parse.js";
import { chunkDocument } from "../src/ingest/chunk.js";

const row = (cells: string[]) =>
  new TableRow({ children: cells.map((c) => new TableCell({ children: [new Paragraph(c)] })) });

async function makeDocx(): Promise<Buffer> {
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: "Expense rules", heading: HeadingLevel.HEADING_1 }),
          new Paragraph("Claims must be filed within 30 days."),
          new Paragraph({ text: "Receipts are required", bullet: { level: 0 } }),
          new Paragraph({ text: "Alcohol is not reimbursed", bullet: { level: 0 } }),
          new Paragraph({ text: "Limits", heading: HeadingLevel.HEADING_2 }),
          new Table({
            rows: [row(["Category", "Daily limit"]), row(["Meals", "55 EUR"]), row(["Hotel", "180 EUR"])],
          }),
        ],
      },
    ],
  });
  return Packer.toBuffer(doc);
}

describe("Word documents", () => {
  it("are detected from their bytes", async () => {
    expect(detectKind(await makeDocx(), "rules.docx")).toBe("docx");
  });

  it("keep headings, lists and tables", async () => {
    const parsed = await parseDocument(await makeDocx(), "docx");
    const blocks = parsed.pages[0].blocks;
    expect(blocks).toContainEqual({ kind: "text", text: "## Expense rules" });
    expect(blocks).toContainEqual({ kind: "text", text: "Claims must be filed within 30 days." });
    expect(blocks).toContainEqual({ kind: "text", text: "- Receipts are required\n- Alcohol is not reimbursed" });
    expect(blocks).toContainEqual({
      kind: "table",
      rows: [
        ["Category", "Daily limit"],
        ["Meals", "55 EUR"],
        ["Hotel", "180 EUR"],
      ],
    });
  });

  it("chunk with the table under its heading", async () => {
    const chunks = chunkDocument(await parseDocument(await makeDocx(), "docx"), "Expenses");
    const all = chunks.map((c) => c.content).join("\n");
    expect(all).toContain("## Limits\n\n| Category | Daily limit |\n| --- | --- |\n| Meals | 55 EUR |\n| Hotel | 180 EUR |");
    expect(chunks.every((c) => c.pageStart === null)).toBe(true);
  });
});

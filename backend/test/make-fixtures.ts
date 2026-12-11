/**
 * Generates the test PDFs in test/fixtures. Run: npx tsx test/make-fixtures.ts
 * Synthetic on purpose: no real personal documents in the repo.
 */
import { PDFDocument, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";
import { mkdir, writeFile } from "node:fs/promises";

const OUT = new URL("./fixtures/", import.meta.url);

type Line = { text: string; size?: number; bold?: boolean };

async function makePdf(build: (doc: Doc) => void): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const doc = new Doc(pdf, await pdf.embedFont(StandardFonts.Helvetica), await pdf.embedFont(StandardFonts.HelveticaBold));
  build(doc);
  return pdf.save();
}

class Doc {
  page!: PDFPage;
  y = 0;
  constructor(
    private pdf: PDFDocument,
    private font: PDFFont,
    private bold: PDFFont,
  ) {
    this.newPage();
  }
  newPage() {
    this.page = this.pdf.addPage([612, 792]);
    this.y = 740;
  }
  ensure(space: number) {
    if (this.y - space < 60) this.newPage();
  }
  line({ text, size = 11, bold = false }: Line) {
    this.ensure(size + 6);
    this.page.drawText(text, { x: 60, y: this.y, size, font: bold ? this.bold : this.font });
    this.y -= size + 6;
  }
  para(text: string) {
    // naive wrap at ~90 chars
    const words = text.split(" ");
    let cur = "";
    for (const w of words) {
      if ((cur + " " + w).length > 90) {
        this.line({ text: cur });
        cur = w;
      } else cur = cur ? cur + " " + w : w;
    }
    if (cur) this.line({ text: cur });
    this.y -= 6;
  }
  /** Table drawn as positioned cells, like most generated PDFs. Header repeats on page break. */
  table(cols: number[], header: string[], rows: string[][]) {
    const drawRow = (cells: string[], bold: boolean) => {
      this.ensure(18);
      cells.forEach((c, i) =>
        this.page.drawText(c, { x: cols[i], y: this.y, size: 10, font: bold ? this.bold : this.font }),
      );
      this.y -= 16;
    };
    drawRow(header, true);
    for (const r of rows) {
      if (this.y - 18 < 60) {
        this.newPage();
        drawRow(header, true);
      }
      drawRow(r, false);
    }
    this.y -= 10;
  }
}

const FILLER =
  "This section explains how the policy applies to employees in every office. Managers are responsible for applying it consistently and for keeping records. Questions should be sent to the People team, who will reply within five working days.";

function leavePolicy(version: 1 | 2) {
  const annual = version === 1 ? ["18", "21", "24", "26"] : ["20", "23", "26", "28"];
  return makePdf((d) => {
    d.line({ text: `Acme Corp Leave Policy (version ${version})`, size: 18, bold: true });
    d.line({ text: version === 1 ? "Effective 1 January 2025" : "Effective 1 July 2026" });
    d.y -= 10;
    d.line({ text: "1. Purpose", size: 13, bold: true });
    d.para(FILLER);
    d.para(FILLER);
    d.line({ text: "2. Annual leave entitlement", size: 13, bold: true });
    d.para("Annual leave depends on completed years of service, as shown in the table below.");
    d.table(
      [60, 230, 360, 470],
      ["Years of service", "Annual leave (days)", "Sick leave (days)", "Carry over"],
      [
        ["0-2", annual[0], "10", "5 days"],
        ["3-5", annual[1], "12", "5 days"],
        ["6-10", annual[2], "12", "8 days"],
        ["10+", annual[3], "15", "10 days"],
      ],
    );
    d.line({ text: "3. Parental leave", size: 13, bold: true });
    d.para(
      version === 1
        ? "Primary carers receive 16 weeks of paid parental leave. Secondary carers receive 4 weeks."
        : "Primary carers receive 26 weeks of paid parental leave. Secondary carers receive 8 weeks.",
    );
    d.newPage();
    d.line({ text: "4. Regional public holidays", size: 13, bold: true });
    d.para("Public holidays observed per office. This table continues across pages.");
    const offices = ["London", "Berlin", "Austin", "Chennai", "Sydney", "Toronto", "Dublin", "Tokyo"];
    const rows: string[][] = [];
    for (let i = 0; i < 48; i++) {
      rows.push([offices[i % 8], `Holiday ${i + 1}`, `2026-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 27) + 1).padStart(2, "0")}`]);
    }
    d.table([60, 200, 380], ["Office", "Holiday", "Date"], rows);
    d.line({ text: "5. Contact", size: 13, bold: true });
    d.para("Contact the People team at people@acme.example for any leave questions.");
  });
}

/**
 * The layout that broke on a real brief: a title wrapped over two lines, a
 * table with centred headers, and a row whose details cell wraps onto two
 * lines with its label vertically centred between them.
 */
async function wrappedTable() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  const t = (s: string, x: number, y: number, size = 11) => page.drawText(s, { x, y, size, font });
  t("Project Brief: Build A Document", 72, 674, 23);
  t("Assistant", 72, 644, 23);
  t("Build an app where anyone can upload documents and ask questions about them.", 72, 612);
  t("Item", 94, 557);
  t("Details", 313, 557);
  t("Deadline", 73, 516);
  t("48 hours from receiving this brief", 143, 516);
  t("Stack", 73, 467); // vertically centred between its cell's two lines
  t("TypeScript throughout: a Next.js and Tailwind CSS frontend, an Express", 143, 474);
  t("backend. Everything else is your choice", 140, 460);
  t("AI tools", 73, 418);
  t("Expected. Use any assistant you like", 143, 418);
  t("The problem", 72, 366, 17);
  t("People keep important information in documents.", 72, 337);
  return pdf.save();
}

/** A page with no text layer at all, like a scanned document. */
async function scanned() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  page.drawRectangle({ x: 60, y: 600, width: 400, height: 120 });
  return pdf.save();
}

await mkdir(OUT, { recursive: true });
await writeFile(new URL("leave-policy-v1.pdf", OUT), await leavePolicy(1));
await writeFile(new URL("leave-policy-v2.pdf", OUT), await leavePolicy(2));
await writeFile(new URL("scanned.pdf", OUT), await scanned());
await writeFile(new URL("wrapped-table.pdf", OUT), await wrappedTable());
console.log("fixtures written");

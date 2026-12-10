export type Block =
  | { kind: "text"; text: string }
  /** rows[0] is the header row as it appeared in the document. */
  | { kind: "table"; rows: string[][] };

export type ParsedPage = {
  /** 1-based page number, or null for formats without pages (DOCX, TXT). */
  page: number | null;
  blocks: Block[];
};

export type ParsedDocument = {
  pages: ParsedPage[];
  pageCount: number | null;
};

/** A problem with the user's file (shown to them), not a bug in our code. */
export class UserFacingError extends Error {}

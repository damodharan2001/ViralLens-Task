import { pool, tx } from "../db/index.js";
import { currentEmbeddingSpace, embedQuery, toVector } from "../lib/llm.js";

export type RetrievedChunk = {
  id: string;
  documentId: string;
  title: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
  /** Cosine distance to the question (0 = identical, 2 = opposite). */
  distance: number;
  /** True if the chunk shares words with the question (full-text match). */
  keywordHit: boolean;
  score: number;
};

const CANDIDATES = 20;
const RRF_K = 60;

/**
 * Hybrid search over the signed-in user's CURRENT document versions only.
 * Vector search finds meaning; keyword search finds exact terms (codes, names,
 * numbers in tables) that embeddings blur. Results are merged with
 * reciprocal rank fusion.
 */
export async function retrieve(
  userId: string,
  question: string,
  opts: { limit?: number; documentIds?: string[] } = {},
): Promise<RetrievedChunk[]> {
  const limit = opts.limit ?? 5;
  const [query, spaceId] = await Promise.all([embedQuery(question), currentEmbeddingSpace()]);
  const vec = toVector(query);
  const docFilter = opts.documentIds?.length ? opts.documentIds : null;

  return tx(async (c) => {
    // The HNSW index searches all users' vectors and then filters to this
    // user. Iterative scan keeps searching until it has enough of THIS
    // user's chunks, instead of returning too few (or none).
    await c.query("SET LOCAL hnsw.iterative_scan = relaxed_order");

    const { rows } = await c.query<{
      id: string;
      document_id: string;
      title: string;
      version: number;
      page_start: number | null;
      page_end: number | null;
      content: string;
      distance: number;
      keyword_hit: boolean;
      score: number;
    }>(
      `WITH scoped AS (
         SELECT c.* FROM chunks c
         JOIN document_versions v ON v.id = c.version_id AND v.is_current AND v.status = 'ready'
           -- Only vectors comparable with the question's (see embedding_spaces).
           AND v.embedding_space_id = $6
         WHERE c.user_id = $1
           AND ($4::uuid[] IS NULL OR c.document_id = ANY($4))
       ),
       vec AS (
         SELECT id, row_number() OVER (ORDER BY embedding <=> $2::vector) AS r
         FROM (SELECT id, embedding FROM scoped ORDER BY embedding <=> $2::vector LIMIT ${CANDIDATES}) t
       ),
       q AS (
         -- OR the words together: a natural-language question rarely has
         -- every word in one chunk, so AND (the default) matches nothing.
         SELECT CASE WHEN p::text = '' THEN NULL ELSE to_tsquery('english', replace(p::text, '&', '|')) END AS q
         FROM plainto_tsquery('english', $3) p
       ),
       kw AS (
         SELECT id, row_number() OVER (ORDER BY ts_rank_cd(tsv, q.q) DESC) AS r
         FROM (SELECT s.id, s.tsv FROM scoped s, q WHERE q.q IS NOT NULL AND s.tsv @@ q.q
               ORDER BY ts_rank_cd(s.tsv, q.q) DESC LIMIT ${CANDIDATES}) t, q
       ),
       fused AS (
         SELECT COALESCE(vec.id, kw.id) AS id,
                COALESCE(1.0 / (${RRF_K} + vec.r), 0) + COALESCE(1.0 / (${RRF_K} + kw.r), 0) AS score,
                kw.id IS NOT NULL AS keyword_hit
         FROM vec FULL OUTER JOIN kw ON vec.id = kw.id
       )
       SELECT s.id, s.document_id, d.title, v.version, s.page_start, s.page_end, s.content,
              (s.embedding <=> $2::vector) AS distance, f.keyword_hit, f.score
       FROM fused f
       JOIN scoped s ON s.id = f.id
       JOIN documents d ON d.id = s.document_id
       JOIN document_versions v ON v.id = s.version_id
       ORDER BY f.score DESC
       LIMIT $5`,
      [userId, vec, question, docFilter, limit, spaceId],
    );

    return rows.map((r) => ({
      id: r.id,
      documentId: r.document_id,
      title: r.title,
      version: r.version,
      pageStart: r.page_start,
      pageEnd: r.page_end,
      content: r.content,
      distance: Number(r.distance),
      keywordHit: r.keyword_hit,
      score: Number(r.score),
    }));
  });
}

/**
 * The first passages of the user's most recent searchable documents, for
 * questions about a document as a whole ("what is this document?").
 * Similarity search is the wrong tool there: it matches the words "the
 * document", not the content that describes what the document is.
 */
export async function openingPassages(
  userId: string,
  opts: { documentIds?: string[]; perDocument?: number; maxDocuments?: number } = {},
): Promise<RetrievedChunk[]> {
  const spaceId = await currentEmbeddingSpace();
  const { rows } = await pool.query<{
    id: string;
    document_id: string;
    title: string;
    version: number;
    page_start: number | null;
    page_end: number | null;
    content: string;
  }>(
    `WITH docs AS (
       SELECT d.id, d.title, v.id AS version_id, v.version
       FROM documents d
       JOIN document_versions v ON v.document_id = d.id AND v.is_current AND v.status = 'ready'
         AND v.embedding_space_id = $2
       WHERE d.user_id = $1 AND ($3::uuid[] IS NULL OR d.id = ANY($3))
       ORDER BY v.created_at DESC
       LIMIT $4
     )
     SELECT c.id, c.document_id, docs.title, docs.version, c.page_start, c.page_end, c.content
     FROM docs JOIN chunks c ON c.version_id = docs.version_id
     WHERE c.chunk_index < $5
     ORDER BY docs.version_id, c.chunk_index`,
    [userId, spaceId, opts.documentIds?.length ? opts.documentIds : null, opts.maxDocuments ?? 3, opts.perDocument ?? 2],
  );
  return rows.map((r) => ({
    id: r.id,
    documentId: r.document_id,
    title: r.title,
    version: r.version,
    pageStart: r.page_start,
    pageEnd: r.page_end,
    content: r.content,
    distance: 0,
    keywordHit: false,
    score: 1,
  }));
}

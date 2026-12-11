-- Idempotent schema; applied on backend start.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- A logical document ("Employee Handbook"). Versions hang off it.
CREATE TABLE IF NOT EXISTS documents (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS documents_user_idx ON documents(user_id);

-- One uploaded file. Only the version with is_current = true is ever searched.
CREATE TABLE IF NOT EXISTS document_versions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id         uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version             int  NOT NULL,
  filename            text NOT NULL,
  mime_type           text NOT NULL,
  size_bytes          int  NOT NULL,
  sha256              text NOT NULL,
  status              text NOT NULL DEFAULT 'processing'
                        CHECK (status IN ('processing','ready','failed')),
  error               text,
  page_count          int,
  summary             text,
  suggested_questions jsonb,
  is_current          boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version)
);
-- At most one current version per document.
CREATE UNIQUE INDEX IF NOT EXISTS one_current_version
  ON document_versions(document_id) WHERE is_current;

CREATE TABLE IF NOT EXISTS chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id  uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  chunk_index int  NOT NULL,
  page_start  int,
  page_end    int,
  content     text NOT NULL,
  embedding   vector(768) NOT NULL, -- = EMBEDDING_DIM in config.ts
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);
CREATE INDEX IF NOT EXISTS chunks_user_idx ON chunks(user_id);
CREATE INDEX IF NOT EXISTS chunks_version_idx ON chunks(version_id);
CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin(tsv);
CREATE INDEX IF NOT EXISTS chunks_embedding_idx ON chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      text NOT NULL DEFAULT 'New chat',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user','assistant')),
  content         text NOT NULL,
  -- Snapshot of cited text is NOT stored: citations reference chunk ids, so
  -- deleting a document makes its citations unresolvable ("source deleted").
  citations       jsonb NOT NULL DEFAULT '[]',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_conv_idx ON messages(conversation_id, created_at);

-- Embeddings from different model servers (or versions) are not comparable,
-- even for the same model name: Ollama 0.24 vs 0.40 gave nomic-embed-text
-- vectors up to 0.34 apart for identical text. Each distinct setup is an
-- "embedding space", identified by how it embeds a fixed probe sentence.
-- Search only uses chunks from the current space; others get re-embedded.
CREATE TABLE IF NOT EXISTS embedding_spaces (
  id         serial PRIMARY KEY,
  model      text NOT NULL,
  probe      vector(768) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE document_versions
  ADD COLUMN IF NOT EXISTS embedding_space_id int REFERENCES embedding_spaces(id);

-- Outcome of an assistant message: answered | not_found | unverified.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS status text;

-- Overview for documents the user didn't write: pending | ready | ready_partial | failed.
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS summary_status text;
-- e.g. [{"code":"possible_prompt_injection","excerpt":"..."}]
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS warnings jsonb NOT NULL DEFAULT '[]';

-- Secrets the app generates itself so `docker compose up` needs no setup.
CREATE TABLE IF NOT EXISTS app_secrets (
  name       text PRIMARY KEY,
  value      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Live progress while processing, so the UI can say exactly what's happening.
-- stage: queued | reading | indexing | finishing (status says when it's done).
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS stage text;
-- e.g. {"done": 12, "total": 40}
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS progress jsonb NOT NULL DEFAULT '{}';
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS chunk_count int;
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS table_count int;

-- Which parser version produced this version's text (see PARSER_VERSION).
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS parser_version int NOT NULL DEFAULT 1;

-- Which AI writes this user's answers: 'local' or 'openai' (the switch in the
-- website header). Search embeddings are the server's either way.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_choice text NOT NULL DEFAULT 'local';

-- A user's own OpenAI key, encrypted (lib/userKeys.ts), and a hint to show.
-- Lives on the users row, so deleting the account deletes it.
ALTER TABLE users ADD COLUMN IF NOT EXISTS openai_key_enc text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS openai_key_hint text;

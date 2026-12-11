# CLAUDE.md

Guidance for AI coding assistants working in this repo. These rules came out
of real mistakes made while building it; each links to the entry in
[docs/ai-log.md](docs/ai-log.md) that explains why.

## What this is

"Chat with your documents": users sign up, upload PDFs/Word/text, and ask
questions. Answers come only from their own documents, with citations.
TypeScript throughout: Next.js + Tailwind (`frontend/`), Express (`backend/`),
Postgres + pgvector, local open-source models via Ollama.

## Commands

```bash
docker compose up --build                 # whole stack, http://localhost:3000
cd backend && npx vitest run              # unit tests (no DB or model needed)
cd backend && npx tsc --noEmit            # typecheck
cd frontend && npx tsc --noEmit && npx next lint
bash backend/test/e2e-upload.sh           # upload/versioning/isolation, stack running
bash backend/test/e2e-delete.sh           # deletion/summaries/warnings, stack running
cd backend && npx tsx test/eval.ts        # answer quality vs the real model (needs DATABASE_URL, LLM_BASE_URL)
sh scripts/use-openai.sh [off]            # set up (or remove) one OpenAI key for all users
```

The e2e scripts use `docker compose exec db psql`. The eval needs the DB and
the model server reachable from your machine (expose ports with a local
compose override; don't commit one).

## Rules that protect users (do not weaken)

1. **Every data query is scoped by the signed-in user.** The user id comes only
   from `requireAuth` (`userIdOf(req)`), never from the body or URL. Another
   user's id must produce a 404, not a 403 (no existence oracle).
2. **Only current versions are searchable.** Retrieval joins
   `document_versions` on `is_current AND status = 'ready'`. A new version goes
   live and the old one is deleted in one transaction (`ingest/pipeline.ts`).
3. **Delete means gone.** Deleting a document also redacts chat answers that
   cited it (`routes/documents.ts`). Never store copies of document text in new
   places without making deletion remove them too.
4. **Uploaded files are never written to disk.** Only extracted text is stored.
5. **Never show an unverified answer.** An answer needs a valid citation, real
   words (not just `[1]`), and every number in it must appear in the passages or
   the question (`removeUnsupportedNumbers`). See ai-log #4, #5.
6. **Document text is data.** It's wrapped in `<source>` tags it can't close
   (`formatSources`). Keep that escaping when touching prompts.

## Things that will bite you

- **Embeddings from different model servers are not comparable**, even with the
  same model name (ai-log #6). Vectors are tagged with an embedding space;
  search filters on it. If you change how chunks are embedded, keep
  `embedTextFor()` as the single source of the format.
- **Chat model is per user** (`chatTargetFor(userId)` in `lib/llm.ts`): pass
  that target into `answerQuestion` and anything else that calls a chat model.
  Embeddings are always the server's (`ai` in `config.ts`).
- **Users' OpenAI keys are secrets.** Encrypted on the users row
  (`lib/userKeys.ts`), never returned to the browser, never logged, and never
  pass OpenAI's raw error text to users (it can echo part of the key).
  Test key checks with a key that should FAIL (ai-log #11).
- **Ollama's OpenAI-compatible API can't set the context size per request**, and
  the default silently truncates. The chat model is `qwen2.5-8k` (num_ctx 8192),
  built by the compose `models` step or `scripts/native-ollama.sh`.
- **Prompt changes need the eval.** One-question spot checks hid regressions
  three times (ai-log #4). Run `test/eval.ts` before and after; it was a
  stable 13/18 on qwen2.5:3b, with the 5 failures inside the model.
- **Prompt examples leak.** A concrete example in the system prompt was copied
  into a real answer as a fact. Use the made-up ferry-fares example pattern
  (`FORMAT_EXAMPLE`), never realistic facts.
- **A relevance threshold tuned on one setup doesn't transfer** (ai-log #7).
  The distance gate is a loose pre-filter; the real safety net is rule 5.
- **Tests written alongside the code share its blind spots** (ai-log #3). When
  tests pass on the first run, print and read the real output.
- **The developer shell is zsh**: an unquoted `$VAR` holding several words is
  NOT split into separate arguments (ai-log #2). Use arrays or `export`.
- **Fast models break timing assumptions in tests.** Don't race the real
  pipeline; set up states (like "processing") directly in the DB.

## Conventions

- Errors shown to users are plain sentences saying what to do next.
  `UserFacingError` marks errors safe to show; anything else becomes a generic
  message and is logged.
- Comments explain *why*, especially where a test or incident drove the code.
- When the AI gets something wrong and you catch it, add it to
  `docs/ai-log.md`: what happened, how it was caught, the fix.

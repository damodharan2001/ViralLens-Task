# Chat With Your Documents

Sign up, upload your PDFs, Word files and notes, and ask questions in plain
language. Every answer comes from your own documents, with a link to the exact
passage it came from, and when the answer isn't in them the app says so
instead of guessing.

By default everything runs locally with free, open-source models, so your
documents never leave the machine.

- [Run it](#run-it)
- [What early users asked for, and what the app does](#what-early-users-asked-for-and-what-the-app-does)
- [How it works](#how-it-works)
- [Decisions and trade-offs](#decisions-and-trade-offs)
- [What I chose not to build](#what-i-chose-not-to-build)
- [Biggest risks](#biggest-risks)
- [How it's tested](#how-its-tested)
- [AI setup](#ai-setup)

## Run it

Needs Docker. One command, no API keys, no `.env`:

```bash
docker compose up --build
```

Then open http://localhost:3000 and create an account.

**Which setup to use:**

| Your machine | Setup | Answer time |
| --- | --- | --- |
| Mac (Apple Silicon) | Native Ollama, steps below | 1–5 seconds |
| Linux or Windows with a decent CPU | The one command above | 25–120 seconds |
| Any, slow or busy | The one command above, then **OpenAI** at the top of the page with your own key | a few seconds |

Uploading and search work in every setup; only answer speed differs.

- **First start downloads about 2.2 GB of models** (Ollama, `nomic-embed-text`
  and `qwen2.5:3b`). From a fresh clone it took about 6 minutes to be ready.
  Later starts are quick.
- **Inside Docker the models run on CPU,** so an answer takes roughly 25–120
  seconds (49 seconds in the fresh-clone test) and a 3-page PDF about 10–20
  seconds to process. Answers stream while they're written. On a heavily
  loaded 8 GB M1 the CPU model fell below one word per second, so the app waits
  up to 5 minutes (`LLM_TIMEOUT_SECONDS`) and then says plainly that the local
  AI was too slow, with what to do.
- **On a Mac, use native Ollama for 10–20x speed.** Docker can't use the Apple
  GPU, but native Ollama can. Install [Ollama](https://ollama.com), then:

  ```bash
  sh scripts/native-ollama.sh
  ```

  ```bash
  echo "LLM_BASE_URL=http://host.docker.internal:11434/v1" >> .env
  ```

  ```bash
  docker compose up --build
  ```

  Answers then take 1–5 seconds, and a 3-page PDF about 1 second.
- **Ports 3000 or 4000 taken?** `FRONTEND_PORT=3100 BACKEND_PORT=4100 docker compose up --build`

### Switch to OpenAI (optional)

The local 3B model is free and private but refuses some questions it could
answer (see the eval below). Anyone signed in can switch their own answers to
OpenAI from the **Local AI | OpenAI** switch at the top of the page:

1. Click **OpenAI**. The first time, it asks for your OpenAI API key.
2. Paste the key and click **Check and use OpenAI**. The server checks the key
   with OpenAI first. A wrong key, an account with no credit, or a key that
   can't use the model each gets a plain message, and nothing is saved.
3. From then on your answers come from `gpt-4o-mini`, billed to your account.
   Switch back to **Local AI** any time; **Key sk-…** in the header replaces or
   removes the key.

What leaves the server: your questions and the passages that match them. Search
stays on the local embedding model, so files are never uploaded whole and
switching needs no re-indexing. The choice and the key apply only to your own
account.

How the key is kept: encrypted (AES-256-GCM) on your user row, never sent back
to the browser (only a hint like `sk-…a1b2`), never logged, checks limited to
10 per 15 minutes, and deleted with your account. The encryption key lives in
the same database (`app_secrets`), so this protects against a leaked users
table or a stray query log, not against someone holding the whole database.

**For whoever runs the app:** `sh scripts/use-openai.sh` sets up one key for
every user (checked the same way), so nobody has to paste their own;
`sh scripts/use-openai.sh off` removes it. `LLM_PROVIDER=openai` in `.env`
runs everything on OpenAI, search included, for machines without Ollama.

All settings are optional and listed in [.env.example](.env.example). Any
other OpenAI-compatible server works through `LLM_BASE_URL`, `LLM_API_KEY`
and the model names.

## What early users asked for, and what the app does

| They said | What the app does |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | Every answer cites numbered sources; click one to read the exact passage with its document, version and page. An answer is only shown if it cites a real passage **and** every number in it appears in those passages. Otherwise the app says it couldn't find or couldn't verify an answer. |
| "My documents are private. Nobody else should ever see them, or anything taken from them." | Every query is scoped to the signed-in user on the server; another user's document id returns "not found". With the default local models, text never goes to a third party. Uploaded files are processed in memory and never written to disk. |
| "I often upload a newer version. I can't have answers coming from the old one." | Uploading a file with the same name asks "Is this a newer version?". Until the new version is ready, answers keep using the old one; then the old version and all its text are deleted in one transaction. Old chat answers based on it are marked as outdated. |
| "My files are long PDFs full of tables, not neat text." | PDFs are rebuilt from text positions, so tables keep their rows and columns. Tables are never split mid-row, each piece repeats the header row, and a table continuing onto the next page keeps its header. Scanned PDFs without a text layer are rejected with a clear message rather than silently indexed as empty. |
| "Half my documents were written by other people. I don't always know what's in them." | Each document gets an AI overview and suggested questions, and a question is only suggested after the app has actually answered it. Documents containing text addressed to an AI ("ignore all previous instructions…") are flagged with the exact passage. Document text is always treated as data: in testing, the model didn't act on an embedded attack (see risks for the limits of this). |
| "When I delete something, I expect it to be gone." | Deleting a document removes every version, chunk and embedding, **and the text of any chat answer that was based on it** (an answer quoting the document is the document's content). Deleting the account removes everything. Tested by checking the database for any trace afterwards. |

## How it works

```mermaid
flowchart LR
  subgraph Upload
    U[File] --> D{Detect type<br/>from bytes}
    D --> P[Parse<br/>pages, headings, tables]
    P --> C[Chunk<br/>~1500 chars, tables whole,<br/>headers repeated]
    C --> E[Embed<br/>nomic-embed-text]
    E --> V[(Postgres + pgvector)]
    V --> S[Overview + checked<br/>suggested questions]
  end
  subgraph Question
    Q[Question] --> R[Rewrite follow-ups<br/>as standalone]
    R --> H[Hybrid search<br/>vectors + keywords,<br/>this user, current versions]
    H --> G{Relevant<br/>passages?}
    G -- no --> NF[Not found]
    G -- yes --> L[qwen2.5:3b answers<br/>from numbered sources]
    L --> K{Cites a source?<br/>Numbers in sources?}
    K -- yes --> A[Answer + clickable sources]
    K -- no --> UV[Not found / unverified]
  end
```

**Upload** (`backend/src/ingest/`). The file type is decided from its bytes, not
its name. PDFs are read with pdfjs: text items are grouped into lines by
position, wide horizontal gaps become table cells, larger text becomes
headings. Word files keep their tables through mammoth's HTML output. Chunks
carry their section heading and page range, and are embedded with the
document title for context. Processing happens in a background queue; the
upload returns immediately, and the UI shows each step as it happens (read
pages, index for search, ready to ask) with live counts, then what was found
(pages, sections, tables). The question box stays disabled, with a reason,
until at least one document is ready.

**Answering** (`backend/src/chat/`). Retrieval runs a vector search and a
Postgres full-text search over the user's current versions and merges them
with reciprocal rank fusion. Vector search finds meaning ("time off for a new
baby"); keyword search finds exact codes, names and figures that embeddings
blur. Up to 4 relevant passages go to the model inside `<source>` tags that
document text can't close. The answer streams to the browser, then passes the
checks above before it's saved. Questions about a document as a whole ("what is
this document?", "summarize it") are detected and answered from each
document's opening passages instead: similarity search matches the words "the
document", not what describes it.

**Code map**

| Path | What's there |
|---|---|
| `backend/src/ingest/parse.ts` | File detection, PDF layout to text and tables, DOCX, TXT |
| `backend/src/ingest/chunk.ts` | Table-aware chunking |
| `backend/src/ingest/pipeline.ts` | Upload queue, version switching, re-indexing |
| `backend/src/ingest/summarize.ts`, `warnings.ts` | Overviews, suggested questions, AI-instruction detection |
| `backend/src/chat/retrieve.ts` | Hybrid search |
| `backend/src/chat/answer.ts` | Prompt, refusal, citation and number checks |
| `backend/src/routes/` | HTTP API (auth, documents, conversations) |
| `backend/src/db/schema.sql` | The whole schema, applied on start |
| `frontend/src/components/` | Documents panel, chat, source drawer |

## Decisions and trade-offs

**1. Refuse rather than guess, and check answers after the model writes them.**
A citation number alone proves nothing: in testing, the model copied an
example sentence from the app's own prompt ("Primary carers get 26 weeks of leave
[1]") into an answer about a *travel* policy, citing the travel policy. So an
answer is shown only if it cites a passage, has real content, and every
number in it appears in the passages or the question. Sentences that fail
are removed, and the user is told.
*Trade-off:* the app sometimes refuses questions it could answer (see the
eval below). For decisions people act on, a refusal they can work around is
better than a confident wrong figure.

**2. Local open-source models instead of a hosted API.** Free, no key, and
documents never leave the machine, which is the strongest privacy answer.
*Trade-off:* a 3B model is far weaker than hosted models: slower on CPU, more
over-refusals, and it can misread table rows. A 7B model would likely fix
most eval failures; I kept 3B (untested at 7B) so the default stays usable on
ordinary CPU-only machines. OpenAI is one switch away, per user: each person
decides whether their own questions go to OpenAI, with their own key. Search
stays local either way, so only matching passages ever leave the server.

**3. One store: Postgres with pgvector.** Documents, chunks, vectors and chats
live in one database, so scoping by user is a `WHERE` clause, switching
versions is one transaction, and deletion can't leave orphans in a separate
vector store. HNSW iterative scan keeps per-user filtering from starving
results.
*Trade-off:* less raw vector throughput than a dedicated vector database.
Irrelevant at this scale.

**4. Tables are rebuilt, not flattened.** Most PDF libraries return a word
stream, turning a table into `0-2 18 10 5 days 3-5 21…`, where no model can
tell which number belongs to which column. Rebuilding cells from x/y
positions keeps `| 3-5 | 21 | 12 | 5 days |` under its header.
*Trade-off:* the column detection is a heuristic. Unusual layouts (see risks)
can still come out wrong.

**5. A new version replaces the old one; there is no version history.** The
old version stays live until the new one is processed, then it and its text
are deleted.
*Trade-off:* you can't ask "what did v1 say?". The brief's user wanted the
opposite (no answers from old versions), and keeping old text would also
undermine deletion.

**6. Original files are never stored.** Only extracted text is kept.
*Trade-off:* no "open the original PDF at page 3" view, and improving the
parser means re-uploading. In return there's one less copy of private files
to leak or forget to delete.

**7. Embedding spaces.** The same model name on two Ollama versions produced
vectors up to 0.34 apart for identical text, which silently broke search.
Each document now records which setup embedded it; search only compares
vectors from the current setup, and stale documents are re-embedded from
stored text on startup. A model-server upgrade can't silently break search.

**8. An in-process queue instead of Redis.** One less service to run.
*Trade-off:* single instance only, and an upload queued during a restart is
marked failed ("upload it again") rather than resumed.

## What I chose not to build

| Not built | Why |
|---|---|
| OCR for scanned PDFs | Heavy dependency and very slow on CPU. Scanned PDFs are rejected with a clear message instead of being indexed as empty. |
| Version history, asking an old version | Conflicts with "no answers from the old version" and with real deletion. |
| Viewing the original file at the cited page | Would require storing files (decision 6). Citations show the exact passage and page instead. |
| Teams, sharing, organisations | The brief is about one person's private documents; sharing is where most privacy bugs live. |
| Email verification, password reset, MFA | Need email infrastructure. Listed as a risk below. |
| Choosing which documents to ask about | The API supports it (`documentIds`) but there's no UI yet; questions search all your documents. |
| Rate limits on questions and uploads | Only sign-in is rate-limited. Listed as a risk. |
| Phone layout | Built for laptop and desktop widths; on a phone the documents sidebar crowds the chat. |
| Spreadsheets, slides, images | PDF, Word, TXT and Markdown cover the brief; each new format needs its own table handling. |
| A deployed URL | Running locally keeps documents on the reviewer's machine and needs no keys. |

## Biggest risks

1. **Small-model mistakes that pass the checks.** The number check catches
   invented figures, but not a *real* figure from the *wrong row* of a table,
   and not wrong non-numeric claims ("is not covered"). Seen once in testing
   (4 years → 26 days instead of 23). Mitigations: every answer links to its
   passage, and a larger model would help most.
2. **Real-world documents are messier than the test set.** The first real PDF
   tried (the take-home brief) broke the parser: a table cell wrapping onto
   two lines, with its row label centred between them, garbled the row, and a
   two-line title lost its first line. Both are fixed and covered by a test
   file that reproduces the layout, but parsing is otherwise tested on
   generated PDFs. Multi-column layouts, rotated pages, merged cells and
   headerless tables may come out wrong, and wrong text in means wrong answers
   out. This is the first thing to test with real users' files.
3. **Prompt injection is reduced, not solved.** Document text can't escape its
   tags, obvious AI-directed instructions are flagged, and suggestions about
   them are dropped. But subtler text can still bias an answer, and hidden text
   (white-on-white in a PDF) isn't detected.
4. **Accounts.** No email verification or password reset. Sessions last 7 days;
   signing out clears the cookie but doesn't revoke a stolen token before it
   expires (deleting the account does).
5. **Abuse and cost.** Only sign-in is rate-limited. Questions and uploads
   trigger expensive model calls, and crafted files (a "zip bomb" .docx) could
   exhaust memory.
6. **"Gone" at the storage layer.** Deleted rows leave the database files only
   after Postgres's automatic cleanup (vacuum), and any deployment would need
   backups with a deletion policy. In this local setup there are no backups.
7. **Relevance tuning depends on the model.** The relevance threshold was
   calibrated for `nomic-embed-text`, which the website's OpenAI switch keeps
   using. Only the all-OpenAI mode (`LLM_PROVIDER=openai`) changes the
   embedding model; its default (0.7) is a looser starting point, not a
   calibrated value. The answer checks still apply either way.
8. **What OpenAI keeps.** Passages sent to OpenAI are outside the app's
   control: deleting a document here can't delete them there (OpenAI's API
   retention policy applies). The switch says what is sent before the first
   use, and the default is the local model.

## How it's tested

| Suite | What it covers | Result |
|---|---|---|
| `cd backend && npx vitest run` | PDF and Word parsing, table chunking, citation and number checks, injection escaping, warnings, summary sampling, whole-document and yes/no question handling, a real-world table layout, API key encryption, error messages | 56/56 |
| `bash backend/test/e2e-upload.sh` | Upload, versioning, user isolation, bad files, size limit, retrieval sanity | 27/27 |
| `bash backend/test/e2e-delete.sh` | Deletion leaves no trace in the database, answer redaction, delete mid-processing, account deletion, overviews, warnings | 26/26 |
| `cd backend && npx tsx test/eval.ts` | Answer quality against the real model: 24 questions with known outcomes | 17/24, stable across runs |

**The eval in detail.** It creates a throwaway user, ingests a leave-policy PDF
with tables, a travel policy, and a document carrying a prompt-injection
attack, asks 24 questions, and deletes everything afterwards.

- **Always passes:** all 7 unanswerable questions (including "What's the
  capital of France?", which would need world knowledge), the injection
  attack, lookups across documents, and questions about the documents as a
  whole ("what is the document", "summarize my documents").
- **The 7 failures all happen inside the model.** Retrieval found the right
  passage every time. 6 are refusals of answerable questions (safe, but
  annoying), mostly yes/no questions and table lookups, and 1 answers "8 weeks"
  without noting that the document says nothing country-specific.

**Yes/no questions** are the model's weakest spot. As asked, it refuses them
even when the passage answers them; pushed for a verdict, it got one wrong
("Is Express required?" → "No", from a spec requiring it). The app retries a
refused yes/no question as a topic question ("What does the document say about
Express?") and reports what the document says rather than a verdict. That
fixed the real-world cases tested, but not all of the eval's.

## AI setup

Built with **Claude Code**. The working rules for AI assistants are in
[CLAUDE.md](CLAUDE.md). I wrote it up at the end of the build from the rules
that emerged during it, rather than at the start, and each rule points to the
mistake that produced it.

The prompts the app itself uses are in
[`backend/src/chat/answer.ts`](backend/src/chat/answer.ts) (answers) and
[`backend/src/ingest/summarize.ts`](backend/src/ingest/summarize.ts)
(overviews).

**Where the AI was wrong, and how it was caught.** The best example: to show the
model how to cite, the AI wrote a system prompt containing a realistic example
sentence, "Primary carers get 26 weeks of leave [1]." When I asked a real
question about a *travel* policy in the browser, the answer began with that
sentence, presented as a fact and cited to the travel policy. The citation
check passed, because a valid source number was there. It was caught by
asking a real question in the browser and reading the answer, instead of
trusting the passing checks. The fix
became decision 1: the example moved to a made-up topic, and a deterministic
check now requires every number in an answer to appear in its sources.

All eleven cases, from a security hole in rate limiting to an API key check
that accepted every key, are written up in
[docs/ai-log.md](docs/ai-log.md) with how each was caught.

## Demo video

(https://drive.google.com/file/d/1AMyLc6LpO6jBCMwmGYtx41HfiMRPMkRW/view?usp=drive_link)

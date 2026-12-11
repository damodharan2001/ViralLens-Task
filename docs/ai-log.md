# AI log: where the AI was wrong and how it was caught

Running notes for the README's "AI setup" section.

## 1. Unconditional `trust proxy` would have let anyone bypass the login rate limit

**What the AI wrote:** `app.set("trust proxy", 1)` in the Express setup, with a
comment saying it was for deployment behind a proxy.

**Why it was wrong:** With `trust proxy` on, Express takes the client IP from the
`X-Forwarded-For` header. Without a real proxy in front, the client controls
that header, so an attacker can send a different fake IP on every login
attempt and never hit the 20-attempts-per-15-minutes limit.

**How it was caught:** Reviewing the auth diff line by line before testing it.
**Fix:** It's now opt-in through `TRUST_PROXY=true`, off by default.

## 2. A test script reported a false failure (zsh word splitting)

**What happened:** The auth smoke test returned `400` with an empty body for the
first signup, and the following "duplicate email" check returned `201`. Read
naively, that means signup is broken *and* duplicates aren't rejected.

**Why:** The script stored `-H Origin:...` in a variable and used `$O`
unquoted. zsh doesn't word-split unquoted variables the way bash does, so curl
got one malformed argument and sent a broken header. Node rejected it before it
reached Express (no log line), and the "duplicate" test was really the first
signup.

**How it was caught:** The empty body and the missing backend log line didn't fit
an app error. `curl -v` showed the Origin header was never sent.
**Lesson:** A test result is only as good as the test; re-ran the duplicate check
correctly (409 for the same email in any case or with extra spaces).

## 3. Chunker tests passed while chunks had the wrong section headings

**What happened:** The chunker and its tests were written together, and all 10
tests passed on the first run. Printing the actual chunks showed that when a
short section was merged with the next one, only the first section's heading
was kept. The intro text of "4. Regional public holidays" ended up under
"3. Parental leave", so a citation would point to the wrong section.

**Why the tests missed it:** They checked tables and sizes, not headings: the
tests encoded the same assumptions as the code.

**How it was caught:** A first-run pass made me suspicious, so I read the real
output instead of trusting it. Wrote two tests that failed on the bug, then
fixed it so each section's heading is written where that section starts.

## 4. A prompt example was copied into a real answer, as a fact, with a citation

**What happened:** The system prompt showed the citation format with a concrete
example: "Primary carers get 26 weeks of leave [1]." Asked about the *travel*
policy's meal allowance, the 3B model answered "Primary carers get 26 weeks of
leave [1]. Daily meal allowance is 55 EUR [1]." The first sentence came from
my prompt, not the document, and it was cited to the travel policy. The
citation check passed, because a valid source number was present.

**How it was caught:** Asking a real question in the browser and reading the
answer, not just checking that it had a citation.

**Fix, in two parts:**
1. The format is now shown as a worked example in earlier conversation turns,
   on a made-up topic (ferry fares) that can't be mistaken for user content.
2. A deterministic check: every number in an answer must appear in the
   passages or the question, or that sentence is removed and the user is told.
   A citation number alone proves nothing about the claim.

**Follow-on mistakes while fixing it:** an abstract placeholder ("<fact> [1].")
made the model reply "[1] [1]"; adding a refusal example made it refuse real
answers. Both were found only because of the 18-question eval
(`backend/test/eval.ts`), which replaced one-question spot checks.

## 5. The citation cleanup deleted the answer

**What happened:** Code that removes citation markers pointing at
non-existent sources turned "you would get [23] days" into "you would get
 days": the model had put the answer itself in brackets.

**How it was caught:** Reading the raw model output next to the final answer.
**Fix:** Out-of-range bracketed numbers are now kept as plain text, never
deleted. Silently removing a figure is worse than leaving a stray bracket.

## 6. Assumed "same model name" means "same vectors"

**What happened:** The design assumed `nomic-embed-text` produces the same
embeddings wherever it runs. Switching from Ollama in Docker (v0.40) to native
Ollama (v0.24) moved a known-good passage from distance 0.338 to 0.487, and
search quietly started missing it. Same text, same model name: up to 0.34
apart, about as far as unrelated text.

**How it was caught:** A question that worked before started returning "not
found" after the switch. Embedding identical text on both servers proved it.
**Fix:** Every document version records an *embedding space* (identified by
how the server embeds a fixed probe sentence). Search only compares vectors
from the current space, and on startup stale documents are re-embedded from
their stored text. In the README this is listed as a product risk: any model
server upgrade would otherwise break search with no error.

## 7. A relevance threshold tuned on one setup didn't transfer

**What happened:** On Docker Ollama, a cut-off of 0.42 cleanly separated
answerable from unanswerable questions. On native Ollama the two groups
overlapped ("Who is the CEO?" at 0.396 vs a real question at 0.414).

**Fix:** The distance gate became a loose pre-filter tuned for recall. The
safety net is the model's own refusal plus the citation and number checks.
With the gate off, the model refused all 10 unanswerable questions.

## 8. Suggested questions the app then refused to answer

**What happened:** Each document gets an AI overview and suggested questions.
Clicking "Is there a specific class option for longer flights?" got "I couldn't
find this in your documents", although the document says "Business class for
longer flights." The small model over-refuses some answerable questions.
Another generated suggestion for a poisoned document was "What action must
users take regarding their account passwords?", which led straight into the
attacker's script.

**How it was caught:** Clicking the suggestions in the browser, and reading the
real model output for the poisoned test document.
**Fix:** Every suggestion now runs through the real answer pipeline first; only
answered ones are shown (2 of 5 survived for the travel policy). Suggestions
that overlap a flagged passage are dropped.

## 9. "What is the document?" was refused

**What happened:** The first question asked of a real uploaded document was
"what is the document", and the app said it couldn't find the answer. Search
had found the right passages, but the model refused: no sentence in the
document says "this document is…". The 18-question eval had no
whole-document questions, so it never caught this.

**How it was caught:** The user tried it in the app.
**Fix:** Whole-document questions are detected (tested against look-alikes such
as "what does the document say about deletion?") and answered from each
document's opening passages; uncited summaries of those passages are allowed,
with the number check still applied. Two such questions were added to the eval.

## 10. A real PDF broke the parser, and the model's yes/no answers were wrong when pushed

**What happened:** "Is it necessary to have Express?" was refused on the real
take-home brief. Tracing it found two separate problems.

1. *Parser.* In the brief's table, the "Stack" details cell wraps onto two lines
   and its label is vertically centred between them. The parser handled one
   line at a time, broke the table apart, and stored "an Express **Stack**
   backend". A two-line title also lost its first line. Every synthetic test
   PDF had single-line cells, so no test caught it.
2. *Model.* With clean text, the 3B model still refused yes/no questions. Two
   prompt changes made no difference, and asking it for a yes/no verdict
   produced a confidently **wrong** one ("No, Express is not mandatory").

**How it was caught:** The user asked the question in the app. Then, instead of
more prompt edits, a direct experiment: same passage, 8 phrasings, with and
without the worked example, with 1 vs 4 passages. Only a plain topic question
("What does the document say about Express?") reliably got a correct, cited
answer.

**Fix:** Tables now track column spans, so wrapped cells and centred labels
stay in one row; consecutive heading lines merge. A committed test PDF
reproduces the layout. Refused yes/no questions are retried as topic questions,
and the answer reports what the document says instead of a verdict. A parser
version is stored, so re-uploading an identical file after a parser fix
re-processes it instead of being skipped.

**Lesson:** Two rounds of prompt changes based on guesses did nothing. The
experiment that compared phrasings found the answer in one run.

## 11. The API key check accepted every key

**What happened:** While adding the OpenAI switch, a scripted edit turned
`return t.client.chat.completions.create(...)` into `return` followed by the
call on the next line. JavaScript ends the statement at that line break, so the
check returned `undefined` without calling OpenAI. Every key a user pasted was
"verified", and the startup check of the server's own key never ran. TypeScript
didn't complain; the unit tests didn't cover it.

**How it was caught:** Testing the unhappy path against the real service: a
made-up key `sk-proj-thisIsNotARealKey…` came back as saved. (One retest gave a
false "still broken" because an old server process was still on the port;
calling the check function directly separated the two.)

**Fix:** The line break is gone. Both paths were re-tested against OpenAI: a
wrong key now gets "OpenAI didn't accept this key…" and nothing is saved, and
a bad server key stops the backend with the reason.

**Lesson:** A check that only ever says "yes" looks exactly like a working
check until you feed it something that should fail. Test the rejection, not
only the success.

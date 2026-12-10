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

#!/usr/bin/env bash
# End-to-end check of upload, versioning and isolation against a running stack.
# Usage: bash backend/test/e2e-upload.sh   (from the repo root, stack running)
set -uo pipefail
API=${API:-http://localhost:4000}
FIX=backend/test/fixtures
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
pass=0; fail=0
ok()   { echo "  PASS  $1"; pass=$((pass+1)); }
bad()  { echo "  FAIL  $1"; fail=$((fail+1)); }
check(){ if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected $3, got $2)"; fi; }
psql_q(){ docker compose exec -T db psql -U app -d app -tAc "$1"; }

signup(){ curl -s -o /dev/null -c "$TMP/$1" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$1-$RANDOM@example.com\",\"password\":\"test-password-1\"}" "$API/api/auth/signup"; }
upload(){ # jar file [extra -F args...]
  local jar=$1 file=$2; shift 2
  curl -s -o "$TMP/body" -w "%{http_code}" -b "$TMP/$jar" -F "file=@$file" "$@" "$API/api/documents"; }
wait_ready(){ # jar docId -> final status of newest version
  for _ in $(seq 1 180); do
    s=$(curl -s -b "$TMP/$1" "$API/api/documents/$2" | node -pe 'JSON.parse(require("fs").readFileSync(0)).document.versions[0].status')
    [ "$s" != "processing" ] && { echo "$s"; return; }
    sleep 1
  done; echo timeout; }
field(){ node -pe "JSON.parse(require('fs').readFileSync('$TMP/body'))$1"; }

signup alice; signup bob

echo "== Upload v1"
cp "$FIX/leave-policy-v1.pdf" "$TMP/Leave Policy.pdf"
check "upload accepted" "$(upload alice "$TMP/Leave Policy.pdf")" 202
DOC=$(field .documentId)
t0=$(date +%s); st=$(wait_ready alice "$DOC"); echo "  (processed in $(( $(date +%s) - t0 ))s)"
check "v1 becomes ready" "$st" ready
check "v1 has chunks" "$( [ "$(psql_q "SELECT count(*) FROM chunks WHERE document_id='$DOC'")" -gt 3 ] && echo yes)" yes
check "page count stored" "$(psql_q "SELECT page_count FROM document_versions WHERE document_id='$DOC' AND is_current")" 3

echo "== Same name again"
check "same name -> asks if new version" "$(upload alice "$TMP/Leave Policy.pdf")" 409
check "  with code possible_new_version" "$(field .code)" possible_new_version
check "identical file as new version -> unchanged" "$(upload alice "$TMP/Leave Policy.pdf" -F documentId=$DOC)" 200

echo "== While a new version is processing"
# Put a version into 'processing' directly: racing a real upload is flaky
# (with a fast model, processing finishes before the next request).
FAKE=$(psql_q "INSERT INTO document_versions (document_id, user_id, version, filename, mime_type, size_bytes, sha256)
  SELECT id, user_id, 99, 'x.pdf', 'application/pdf', 1, 'fake' FROM documents WHERE id='$DOC' RETURNING id" | head -1)
check "  the old version is still current" "$(psql_q "SELECT version FROM document_versions WHERE document_id='$DOC' AND is_current")" 1
check "  another new version is refused (409)" "$(upload alice "$FIX/leave-policy-v2.pdf" -F documentId=$DOC)" 409
psql_q "DELETE FROM document_versions WHERE id='$FAKE'" >/dev/null

echo "== Upload v2 as a new version"
cp "$FIX/leave-policy-v2.pdf" "$TMP/Leave Policy.pdf"
check "v2 accepted" "$(upload alice "$TMP/Leave Policy.pdf" -F documentId=$DOC)" 202
check "v2 becomes ready" "$(wait_ready alice "$DOC")" ready
check "only v2 remains" "$(psql_q "SELECT string_agg(version::text, ',') FROM document_versions WHERE document_id='$DOC'")" 2
check "no chunks from v1 remain" "$(psql_q "SELECT count(*) FROM chunks WHERE document_id='$DOC' AND content LIKE '%| 0-2 | 18 |%'")" 0
check "v2 table is searchable" "$(psql_q "SELECT count(*) FROM chunks WHERE document_id='$DOC' AND content LIKE '%| 0-2 | 20 |%'")" 1

echo "== Isolation: Bob can't see or touch Alice's document"
check "Bob GET Alice's doc -> 404" "$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/bob" "$API/api/documents/$DOC")" 404
check "Bob upload as version of Alice's doc -> 404" "$(upload bob "$FIX/leave-policy-v1.pdf" -F documentId=$DOC)" 404
check "Bob's list is empty" "$(curl -s -b "$TMP/bob" "$API/api/documents" | node -pe 'JSON.parse(require("fs").readFileSync(0)).documents.length')" 0
check "signed out -> 401" "$(curl -s -o /dev/null -w '%{http_code}' "$API/api/documents")" 401
check "Alice's doc untouched after Bob's attempt" "$(psql_q "SELECT count(*) FROM document_versions WHERE document_id='$DOC'")" 1

echo "== Bad files"
upload alice "$FIX/scanned.pdf" -F asNew=true >/dev/null; SDOC=$(field .documentId)
check "scanned PDF -> failed" "$(wait_ready alice "$SDOC")" failed
check "  with a clear reason" "$(psql_q "SELECT error LIKE '%scanned%' FROM document_versions WHERE document_id='$SDOC'")" t
echo "just text pretending" > "$TMP/fake.pdf"
check "text file named .pdf -> 415" "$(upload alice "$TMP/fake.pdf")" 415
printf '\x00\x01\x02binary' > "$TMP/bin.txt"
check "binary named .txt -> 415" "$(upload alice "$TMP/bin.txt")" 415
head -c $((26*1024*1024)) /dev/zero > "$TMP/big.pdf"
check "26 MB file -> 413" "$(upload alice "$TMP/big.pdf")" 413

echo "== Retrieval sanity: do the embeddings find the right chunk?"
nearest(){ # question -> content of nearest chunk in Alice's doc
  docker compose exec -T backend node -e '
    const q = process.argv[1];
    fetch("http://ollama:11434/v1/embeddings", {method:"POST", headers:{"content-type":"application/json"},
      body: JSON.stringify({model: process.env.EMBEDDING_MODEL || "nomic-embed-text", input: ["search_query: " + q]})})
    .then(r => r.json()).then(j => console.log("[" + j.data[0].embedding.join(",") + "]"));' "$1" > "$TMP/qv"
  psql_q "SELECT left(regexp_replace(content, E'\\\\s+', ' ', 'g'), 70) FROM chunks WHERE document_id='$DOC' ORDER BY embedding <=> '$(cat "$TMP/qv")' LIMIT 1"
}
for q in "How many days of annual leave do I get after 4 years?|Annual leave entitlement" \
         "How long is parental leave for the primary carer?|Parental leave" \
         "Who do I contact about leave?|Contact"; do
  r=$(nearest "${q%%|*}"); case "$r" in *"${q##*|}"*) ok "'${q%%|*}' -> ${q##*|}";; *) bad "'${q%%|*}' -> got: $r";; esac
done

echo; echo "$pass passed, $fail failed"; [ "$fail" = 0 ]

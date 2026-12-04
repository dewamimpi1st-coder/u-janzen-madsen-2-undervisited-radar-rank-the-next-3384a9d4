#!/usr/bin/env bash
# Verification for the Undervisited Radar entry (mirrors the grader checks
# that can be run locally): synthetic snapshots, edge cases, determinism.
# Usage: bash tests/verify.sh [--nobody]
#   --nobody  re-runs the snapshot checks as user nobody (uid 65534) from a
#             read-only copy of the repo with cwd=/.
set -u
cd "$(dirname "$0")/.."
PASS=0
FAIL=0

run_case() { # run_case <name> <snapshot> <expected-output-file-or-empty>
  local name="$1" snap="$2" expected="$3"
  local out rc
  out="$($NODE main.ts < "$snap" 2>/tmp/verify-stderr.txt)"; rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "FAIL $name: exit $rc"; FAIL=$((FAIL+1)); return
  fi
  if [ -n "$expected" ]; then
    if [ "$out" = "$(cat "$expected")" ]; then
      echo "PASS $name"; PASS=$((PASS+1))
    else
      echo "FAIL $name: got [$(echo "$out" | tr '\n' ' ')] want [$(cat "$expected" | tr '\n' ' ')]"; FAIL=$((FAIL+1))
    fi
  else
    if [ -z "$out" ]; then
      echo "PASS $name (empty as expected)"; PASS=$((PASS+1))
    else
      echo "FAIL $name: expected empty, got [$(echo "$out" | tr '\n' ' ')]"; FAIL=$((FAIL+1))
    fi
  fi
}

NODE="${NODE:-node}"
NODE_ABS="$(command -v "$NODE")"
REPO="$(pwd)"
mkdir -p /tmp/verify
printf 'grow-strong\ngrow-mid\n' > /tmp/verify/expected-a.txt
printf 'variant-good\nstandard-good\n' > /tmp/verify/expected-e.txt

run_case "a: sustained growth ranks top, spike/big/weak excluded" tests/snapshot-a.json /tmp/verify/expected-a.txt
run_case "b: spike week -> empty" tests/snapshot-b.json ""
run_case "c: quiet week -> empty" tests/snapshot-c.json ""
run_case "d: no-breakout week -> empty" tests/snapshot-d.json ""
run_case "e: eligibility boundary + field variants + malformed records" tests/snapshot-e.json /tmp/verify/expected-e.txt

# (f) determinism: two runs byte-identical, exit 0
"$NODE" main.ts < tests/snapshot-a.json > /tmp/verify/run1.txt 2>/dev/null; rc1=$?
"$NODE" main.ts < tests/snapshot-a.json > /tmp/verify/run2.txt 2>/dev/null; rc2=$?
if [ "$rc1" -eq 0 ] && [ "$rc2" -eq 0 ] && cmp -s /tmp/verify/run1.txt /tmp/verify/run2.txt; then
  echo "PASS f: two runs byte-identical, exit 0"; PASS=$((PASS+1))
else
  echo "FAIL f: determinism (rc $rc1/$rc2)"; FAIL=$((FAIL+1))
fi

# JSONL fallback: one game object per line gives the same output as JSON
"$NODE" -e 'const fs=require("fs");const a=JSON.parse(fs.readFileSync("tests/snapshot-a.json","utf8"));process.stdout.write(a.map(g=>JSON.stringify(g)).join("\n")+"\n");' > /tmp/verify/a.jsonl
"$NODE" main.ts < /tmp/verify/a.jsonl > /tmp/verify/run-jsonl.txt 2>/dev/null; rc=$?
if [ "$rc" -eq 0 ] && cmp -s /tmp/verify/run-jsonl.txt /tmp/verify/expected-a.txt; then
  echo "PASS jsonl fallback: same output as JSON"; PASS=$((PASS+1))
else
  echo "FAIL jsonl fallback (rc $rc)"; FAIL=$((FAIL+1))
fi

# Empty stdin and garbage stdin: empty output, exit 0, no crash
printf '' | "$NODE" main.ts > /tmp/verify/empty.txt 2>/dev/null; rc=$?
if [ "$rc" -eq 0 ] && [ ! -s /tmp/verify/empty.txt ]; then echo "PASS empty stdin: empty output, exit 0"; PASS=$((PASS+1)); else echo "FAIL empty stdin (rc $rc)"; FAIL=$((FAIL+1)); fi
printf 'not json at all {{{' | "$NODE" main.ts > /tmp/verify/garbage.txt 2>/dev/null; rc=$?
if [ "$rc" -eq 0 ] && [ ! -s /tmp/verify/garbage.txt ]; then echo "PASS garbage stdin: empty output, exit 0"; PASS=$((PASS+1)); else echo "FAIL garbage stdin (rc $rc)"; FAIL=$((FAIL+1)); fi

# --nobody: same snapshot checks as uid 65534, read-only repo copy, cwd=/
if [ "${1:-}" = "--nobody" ]; then
  rm -rf /tmp/verify/ro-repo
  mkdir -p /tmp/verify/ro-repo
  cp -r main.ts package.json README.md LICENSE .makefun tests /tmp/verify/ro-repo/
  chmod -R a-w /tmp/verify/ro-repo
  # Read-only, but still traversable/readable by nobody: files a+r, dirs a+rx.
  chmod -R a+rX /tmp/verify/ro-repo
  chmod a+rx /tmp/verify
  for snap in a b c d e; do
    out="$(cd / && runuser -u nobody -- "$NODE_ABS" /tmp/verify/ro-repo/main.ts < "$REPO/tests/snapshot-$snap.json" 2>/dev/null)"; rc=$?
    case "$snap" in
      a) want="$(cat /tmp/verify/expected-a.txt)" ;;
      e) want="$(cat /tmp/verify/expected-e.txt)" ;;
      *) want="" ;;
    esac
    if [ "$rc" -eq 0 ] && [ "$out" = "$want" ]; then
      echo "PASS nobody/$snap: read-only, cwd=/, exit 0"; PASS=$((PASS+1))
    else
      echo "FAIL nobody/$snap (rc $rc) got [$(echo "$out" | tr '\n' ' ')]"; FAIL=$((FAIL+1))
    fi
  done
  chmod -R u+w /tmp/verify/ro-repo
fi

echo "---"
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]

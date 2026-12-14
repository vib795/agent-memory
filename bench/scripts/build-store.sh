#!/usr/bin/env bash
# Build a synthetic store of N notes through the CLI write path.
# usage: build-store.sh <N> <store-name>
# Creates a synthetic git repo $BENCH_WORK/repos/<store-name>/orders-api (5 commits, fixed dates)
# and runs `write --from-json` from inside it in batches of 100, so repo + captured_sha are
# stamped by the CLI itself. Refuses to reuse an existing store (stores must be fresh).
set -euo pipefail
N=$1; NAME=$2
case "$NAME" in ""|.|..|*/*|*[!A-Za-z0-9._-]*) echo "refusing store name '$NAME'"; exit 1;; esac
case "$N" in ""|*[!0-9]*) echo "refusing N='$N'"; exit 1;; esac
# A caller's GIT_DIR / GIT_WORK_TREE would point git -C at their repository.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_COMMON_DIR GIT_NAMESPACE
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
: "${BENCH_WORK:?BENCH_WORK must be set}"
B=$BENCH_WORK
STORE=$B/stores/$NAME; REPO=$B/repos/$NAME/orders-api; GEN=$B/tmp/gen/$NAME
for d in "$STORE" "$B/repos/$NAME" "$GEN"; do
  if [ -e "$d" ]; then echo "refusing: $d exists (stores must be fresh)"; exit 1; fi
done
mkdir -p "$STORE" "$REPO" "$GEN"
export GIT_CONFIG_NOSYSTEM=1 HOME=$B/fakehome
export GIT_AUTHOR_NAME='Synthetic Author' GIT_AUTHOR_EMAIL=author@example.com
export GIT_COMMITTER_NAME='Synthetic Author' GIT_COMMITTER_EMAIL=author@example.com
export GIT_AUTHOR_DATE='2026-01-01T00:00:00Z' GIT_COMMITTER_DATE='2026-01-01T00:00:00Z'
git -C "$REPO" init -q -b main
for i in 1 2 3 4 5; do
  echo "line $i" >> "$REPO/README.md"; git -C "$REPO" add README.md; git -C "$REPO" commit -q -m "commit $i"
done
node "$HERE/gen-notes.mjs" "$N" 42 > "$GEN/all.json"
GEN="$GEN" node -e "
const fs=require('fs'); const g=process.env.GEN; const a=JSON.parse(fs.readFileSync(g+'/all.json','utf8'));
for(let i=0;i<a.length;i+=100) fs.writeFileSync(g+'/batch-'+String(i/100).padStart(3,'0')+'.json', JSON.stringify(a.slice(i,i+100)));"
cd "$REPO"
for f in "$GEN"/batch-*.json; do
  AM_STORE=$STORE "$HERE/am.sh" write --from-json "$f" > "$f.out" 2>&1 || { echo "write failed for $f"; cat "$f.out"; exit 1; }
done
AM_STORE=$STORE "$HERE/am.sh" compact > "$GEN/compact.out"
echo "$NAME: $(find "$STORE/notes" -name '*.md' | wc -l | tr -d ' ') note files; HEAD=$(git -C "$REPO" rev-parse HEAD)"

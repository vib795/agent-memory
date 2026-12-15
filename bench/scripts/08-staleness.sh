#!/usr/bin/env bash
# Measurement 8: staleness annotation (>=10 commits), doctor review flag (>=100), capture gap (>=50).
# One note captured at HEAD of a fresh synthetic repo, then commits are added one at a time and
# get / tree / doctor / compact --json are run at k = 0, 9, 10, 49, 50, 99, 100 commits after capture.
# Also records which agent targets the sandbox fake home exposes (detectTargets), so doctor's
# "agents detected" line can be checked against it.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P); REPO_ROOT=$(cd "$HERE/../.." && pwd -P)
: "${BENCH_WORK:?}" "${BENCH_OUT:?}"
B=$BENCH_WORK
STORE=$B/stores/stale; REPO=$B/repos/stale/stale-demo; OUT=$BENCH_OUT/08-staleness
for d in "$STORE" "$B/repos/stale" "$OUT"; do [ -e "$d" ] && { echo "refusing: $d exists"; exit 1; }; done
mkdir -p "$STORE" "$REPO" "$OUT"
export GIT_CONFIG_NOSYSTEM=1 HOME=$B/fakehome GIT_AUTHOR_NAME='Synthetic Author' GIT_AUTHOR_EMAIL=author@example.com GIT_COMMITTER_NAME='Synthetic Author' GIT_COMMITTER_EMAIL=author@example.com
git -C "$REPO" init -q -b main
for i in 1 2 3; do git -C "$REPO" commit -q --allow-empty -m "pre-capture $i"; done
cat > "$B/tmp/stale-note.json" <<'JSON'
{"id":"auth-uses-sessions","type":"system","title":"Auth uses server sessions","body":"Auth is handled by server-side sessions stored in postgres; see src/auth/session.ts:42.","edges":[]}
JSON
cd "$REPO"
run() { # label args...
  local label=$1; shift
  { echo "# invocation: AGENT_MEMORY_HOME=\$BENCH_WORK/stores/stale node <repo>/src/bin.js $*" | sed "s#$B#\$BENCH_WORK#g"
    echo "# cwd: \$BENCH_WORK/repos/stale/stale-demo   HEAD: $(git rev-parse HEAD)"
    AM_STORE=$STORE "$HERE/am.sh" "$@" 2>&1; echo "# exit: $?"; } > "$OUT/$label.txt" || true
}
run write write --from-json "$B/tmp/stale-note.json"
CAPTURED=$(git rev-parse HEAD)
k=0
for target in 0 9 10 49 50 99 100; do
  while [ $k -lt $target ]; do k=$((k+1)); git commit -q --allow-empty -m "post-capture $k"; done
  run "k$(printf %03d $k)-get" get auth-uses-sessions
  run "k$(printf %03d $k)-tree" tree
  run "k$(printf %03d $k)-doctor" doctor
  AM_STORE=$STORE "$HERE/am.sh" compact --json > "$OUT/k$(printf %03d $k)-compact.json" 2>&1 || true
done
# detectTargets() against the sandbox fake home only (same env -i as am.sh, HOME=$B/fakehome).
env -i PATH="$(dirname "$(command -v node)"):/usr/bin:/bin" HOME="$B/fakehome" TMPDIR="$B/tmp" NODE_NO_WARNINGS=1 \
  AGENT_MEMORY_HOME="$STORE" AGENT_MEMORY_SKILLS_HOME="$B/fakehome" AGENT_MEMORY_ENGAGEMENT=default \
  node --input-type=module -e "
const { detectTargets } = await import('$REPO_ROOT/src/targets.js');
for (const t of detectTargets()) console.log(t.id ?? t.name ?? t.kind, t.detected, String(t.dir ?? t.path ?? '').split(process.env.HOME).join('\$FAKEHOME'));
" > "$OUT/detectTargets-probe.txt" 2>&1 || true
{
  echo "captured_sha=$CAPTURED"
  for f in "$OUT"/k*-get.txt; do echo "== $(basename "$f")"; grep -E '^## ' "$f" || true; done
  for f in "$OUT"/k*-tree.txt; do echo "== $(basename "$f")"; grep -E 'commits|captured' "$f" | grep -v '^#' || echo '(no gap line)'; done
  for f in "$OUT"/k*-doctor.txt; do echo "== $(basename "$f")"; grep -iE 'stale|review|capture gap|agents detected' "$f" || true; done
  for f in "$OUT"/k*-compact.json; do echo "== $(basename "$f") remember description:"; F="$f" node -e "console.log(JSON.parse(require('fs').readFileSync(process.env.F,'utf8')).nudge)"; done
} > "$OUT/summary.txt"
cat "$OUT/summary.txt"

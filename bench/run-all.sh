#!/usr/bin/env bash
# Run every agent-memory measurement in order against this checkout (the parent of bench/).
#
#   bench/run-all.sh                          # work dir = fresh mktemp -d, results in <work>/out
#   BENCH_WORK=/abs/dir BENCH_OUT=/abs/out bench/run-all.sh
#
# Safety: every CLI call goes through scripts/am.sh or scripts/lib.mjs, which run
# node <repo>/src/bin.js under `env -i` with HOME, TMPDIR, AGENT_MEMORY_HOME (a fresh dir under
# $BENCH_WORK/stores), AGENT_MEMORY_ENGAGEMENT=default and AGENT_MEMORY_SKILLS_HOME all inside
# $BENCH_WORK, and refuse any store outside $BENCH_WORK/stores. `setup`, install, update and
# uninstall are never run. The repo is only read (plus `npm test`). The real ~/.agents and agent
# skill/prompt dirs are only fingerprinted by metadata (lstat), before and after.
set -euo pipefail
BENCH=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
REPO=$(cd "$BENCH/.." && pwd -P)
S=$BENCH/scripts
die() { echo "run-all.sh: $*" >&2; exit 1; }

command -v node >/dev/null || die "node not found"
command -v git >/dev/null || die "git not found"
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=16)?0:1)" \
  || die "node >= 22.16 required (found $(node --version))"

BENCH_WORK=${BENCH_WORK:-$(mktemp -d "${TMPDIR:-/tmp}/agent-memory-bench.XXXXXX")}
mkdir -p "$BENCH_WORK"; BENCH_WORK=$(cd "$BENCH_WORK" && pwd -P)
HOME_REAL=$(cd "$HOME" && pwd -P)
case "$BENCH_WORK" in
  /|"$HOME_REAL"|"$HOME_REAL"/.agents|"$HOME_REAL"/.agents/*|"$REPO"|"$REPO"/*) die "refusing BENCH_WORK=$BENCH_WORK";;
esac
case "$HOME_REAL/" in "$BENCH_WORK"/*) die "refusing BENCH_WORK=$BENCH_WORK: it contains \$HOME";; esac
[ -e "$BENCH_WORK/stores" ] && die "$BENCH_WORK/stores exists; use a fresh BENCH_WORK"
BENCH_OUT=${BENCH_OUT:-$BENCH_WORK/out}
mkdir -p "$BENCH_OUT"; BENCH_OUT=$(cd "$BENCH_OUT" && pwd -P)
[ -e "$BENCH_OUT/01-environment.txt" ] && die "$BENCH_OUT already holds results; use an empty BENCH_OUT"
export BENCH_WORK BENCH_OUT BENCH_GIT=$(command -v git)
mkdir -p "$BENCH_WORK/stores" "$BENCH_WORK/fakehome" "$BENCH_WORK/tmp" "$BENCH_WORK/repos" "$BENCH_WORK/fingerprint"
echo "BENCH_WORK=$BENCH_WORK"; echo "BENCH_OUT=$BENCH_OUT"

T0=$(date +%s)
date -u +%Y-%m-%dT%H:%M:%SZ > "$BENCH_OUT/00-start-time.txt"
node "$S/fingerprint.mjs" > "$BENCH_WORK/fingerprint/before.txt"                 # real dirs: metadata only
git -C "$REPO" status --porcelain=v1 > "$BENCH_OUT/00-git-status-before.txt"

step() { echo "== $*"; }
step 1 environment;          "$S/01-env.sh"
step 2 tests;                "$S/02-tests.sh"
step 3 code size;            "$S/03-size.sh"
step stores;                 for n in 10 50 200 1000; do "$S/build-store.sh" "$n" "base-$n"; done | tee "$BENCH_OUT/04-build-stores.log"
step 4 rebuild;              node "$S/04-rebuild.mjs" > /dev/null
step 5 tiers;                node "$S/05-tiers.mjs" > /dev/null
step 5b tree over cap;       node "$S/05b-tree-overcap.mjs" > /dev/null
step 6 budget;               node "$S/06-budget.mjs" > /dev/null
step 7 latency;              RUNS=${RUNS:-30} node "$S/07-latency.mjs" > /dev/null
step 8 staleness;            "$S/08-staleness.sh" > /dev/null
step 9 redaction;            node "$S/09-redaction.mjs" > /dev/null
step 10 source fingerprint;  node "$S/10-source-fingerprint.mjs"

node "$S/fingerprint.mjs" > "$BENCH_WORK/fingerprint/after.txt"
diff "$BENCH_WORK/fingerprint/before.txt" "$BENCH_WORK/fingerprint/after.txt" > "$BENCH_OUT/99-fingerprint-diff.txt" || true
SHA() { node -e "process.stdout.write(require('crypto').createHash('sha256').update(require('fs').readFileSync(process.argv[1])).digest('hex'))" "$1"; }
{
  echo "entries before: $(wc -l < "$BENCH_WORK/fingerprint/before.txt" | tr -d ' ')  sha256 $(SHA "$BENCH_WORK/fingerprint/before.txt")"
  echo "entries after:  $(wc -l < "$BENCH_WORK/fingerprint/after.txt" | tr -d ' ')  sha256 $(SHA "$BENCH_WORK/fingerprint/after.txt")"
  echo "entries under ~/.agents before/after: $(grep -c '^~/.agents' "$BENCH_WORK/fingerprint/before.txt" || true) / $(grep -c '^~/.agents' "$BENCH_WORK/fingerprint/after.txt" || true)"
  echo "changed lines under ~/.agents: $(grep -cE '^[<>] ~/\.agents' "$BENCH_OUT/99-fingerprint-diff.txt" || true)"
  echo "changed lines elsewhere: $(grep -E '^[<>] ' "$BENCH_OUT/99-fingerprint-diff.txt" | grep -cvE '^[<>] ~/\.agents' || true)"
  echo "fake HOME entries after run: $(find "$BENCH_WORK/fakehome" -mindepth 1 | wc -l | tr -d ' ')"
} > "$BENCH_OUT/99-fingerprint-summary.txt"
git -C "$REPO" status --porcelain=v1 > "$BENCH_OUT/99-git-status-after.txt"
date -u +%Y-%m-%dT%H:%M:%SZ > "$BENCH_OUT/99-end-time.txt"
echo "elapsed_seconds $(( $(date +%s) - T0 ))" >> "$BENCH_OUT/99-end-time.txt"
node "$S/report.mjs"
cat "$BENCH_OUT/99-fingerprint-summary.txt"
echo "done in $(( $(date +%s) - T0 )) s; results: $BENCH_OUT/RESULTS.md"

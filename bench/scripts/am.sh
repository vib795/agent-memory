#!/usr/bin/env bash
# Run the agent-memory CLI from this checkout with a fully sandboxed environment.
# usage: BENCH_WORK=<abs dir> AM_STORE=<dir under $BENCH_WORK/stores> am.sh <args...>   (cwd is preserved)
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
REPO=$(cd "$HERE/../.." && pwd -P)
: "${BENCH_WORK:?BENCH_WORK must be set (run bench/run-all.sh)}"
case "${AM_STORE:-}" in
  "$BENCH_WORK"/stores/*) ;;
  *) echo "am.sh: refusing, AM_STORE='${AM_STORE:-}' is not under $BENCH_WORK/stores" >&2; exit 99;;
esac
case "$AM_STORE" in *..*) echo "am.sh: refusing '..' in AM_STORE" >&2; exit 99;; esac
# Physical containment: a symlink under stores/ must not lead outside it.
P=$AM_STORE; while [ ! -e "$P" ]; do P=$(dirname "$P"); done
ROOT=$(cd "$BENCH_WORK/stores" 2>/dev/null && pwd -P) || { echo "am.sh: no $BENCH_WORK/stores" >&2; exit 99; }
case "$(cd "$P" && pwd -P)/" in "$ROOT"/*) ;; *) echo "am.sh: refusing, AM_STORE resolves outside $ROOT" >&2; exit 99;; esac
NODE=$(command -v node); GITDIR=$(dirname "${BENCH_GIT:-$(command -v git)}")
exec env -i PATH="$(dirname "$NODE"):$GITDIR:/usr/bin:/bin:/usr/sbin:/sbin" \
  HOME="$BENCH_WORK/fakehome" TMPDIR="$BENCH_WORK/tmp" LANG=C.UTF-8 \
  AGENT_MEMORY_HOME="$AM_STORE" AGENT_MEMORY_ENGAGEMENT=default AGENT_MEMORY_SKILLS_HOME="$BENCH_WORK/fakehome" \
  GIT_CONFIG_NOSYSTEM=1 NODE_NO_WARNINGS=1 \
  "$NODE" "$REPO/src/bin.js" "$@"

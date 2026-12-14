#!/usr/bin/env bash
# Measurement 2: test suite. HOME/TMPDIR/AGENT_MEMORY_HOME/AGENT_MEMORY_SKILLS_HOME all point
# into $BENCH_WORK, so no test can reach the real home even if it forgot to.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P); REPO=$(cd "$HERE/../.." && pwd -P)
: "${BENCH_WORK:?}" "${BENCH_OUT:?}"
B=$BENCH_WORK; O=$BENCH_OUT
mkdir -p "$B/tmp/npmtest" "$B/stores/npmtest"
NODE=$(command -v node); GITDIR=$(dirname "${BENCH_GIT:-$(command -v git)}")
cd "$REPO"
# `npm test` is `node --test`; use npm when it sits next to node, else node --test directly.
if [ -x "$(dirname "$NODE")/npm" ]; then CMD=(npm test); else CMD=(node --test); fi
echo "# command: ${CMD[*]}" > "$O/02-npm-test.txt"
env -i PATH="/usr/bin:/bin:$(dirname "$NODE"):$GITDIR" HOME="$B/fakehome" TMPDIR="$B/tmp/npmtest" \
  AGENT_MEMORY_HOME="$B/stores/npmtest" AGENT_MEMORY_SKILLS_HOME="$B/fakehome" npm_config_cache="$B/tmp/npm-cache" \
  "${CMD[@]}" >> "$O/02-npm-test.txt" 2>&1
echo "npm test exit code: $?" >> "$O/02-npm-test.txt"
grep -E '^(# |ℹ )(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)' "$O/02-npm-test.txt" > "$O/02-npm-test-summary.txt"
grep -A6 -F '[pii/v1]' "$O/02-npm-test.txt" | grep -vE '^(✔|--)' | awk '!seen[$0]++' > "$O/02-pii-eval-lines.txt"

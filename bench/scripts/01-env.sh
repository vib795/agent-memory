#!/usr/bin/env bash
# Measurement 1: environment (macOS and Linux).
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P); REPO=$(cd "$HERE/../.." && pwd -P)
: "${BENCH_WORK:?}" "${BENCH_OUT:?}"
{
  echo '$ node --version'; node --version
  echo '$ node -p process.versions.sqlite'; node -p 'process.versions.sqlite'
  if command -v sw_vers >/dev/null; then echo '$ sw_vers'; sw_vers
  elif [ -r /etc/os-release ]; then echo '$ cat /etc/os-release'; cat /etc/os-release; fi
  echo '$ uname -a'; uname -a
  echo '$ node -p os.cpus()[0].model, cpus, totalmem'
  node -e "const o=require('os');console.log(o.cpus()[0].model);console.log('cpus', o.cpus().length);console.log('totalmem', o.totalmem())"
  echo '$ git rev-parse HEAD'; git -C "$REPO" rev-parse HEAD
  echo '$ git describe --tags --always --dirty'; git -C "$REPO" describe --tags --always --dirty
  echo '$ git status --porcelain=v1 | wc -l   (uncommitted entries in the measured tree)'; git -C "$REPO" status --porcelain=v1 | wc -l | tr -d ' '
  echo '$ node -p "require(package.json).version"'; node -p "require('$REPO/package.json').version"
  echo '$ git --version'; git --version
  echo '$ am.sh --version  (store-resolution check)'; cd "$BENCH_WORK/tmp" && AM_STORE=$BENCH_WORK/stores/probe "$HERE/am.sh" --version
  echo '$ am.sh --help | tail -2'; AM_STORE=$BENCH_WORK/stores/probe "$HERE/am.sh" --help | tail -2
  echo '$ AM_STORE=$HOME/.agents/memory am.sh --version   (must refuse, exit 99)'
  AM_STORE="$HOME/.agents/memory" "$HERE/am.sh" --version; echo "exit: $?"
} > "$BENCH_OUT/01-environment.txt" 2>&1

#!/usr/bin/env bash
# Measurement 3: code size, dependencies, import specifiers.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P); REPO=$(cd "$HERE/../.." && pwd -P)
: "${BENCH_OUT:?}"
cd "$REPO"
{
  echo '$ ls src/*.js | wc -l'; ls src/*.js | wc -l
  echo '$ wc -l src/*.js   (physical lines, incl. comments/blank)'; wc -l src/*.js
  echo '$ cat src/*.js | grep -cv "^\s*$"   (non-blank lines)'; cat src/*.js | grep -cv '^[[:space:]]*$'
  echo '$ ls test/'; ls test/
  echo '$ wc -l test/*.js'; wc -l test/*.js
  echo '$ grep -cE "^test\(" test/*.js   (top-level test() calls)'; grep -cE '^test\(' test/*.js
  echo '$ node -p deps/devDeps'
  node -e "const p=require('./package.json');console.log('dependencies key present:', 'dependencies' in p, '| count:', Object.keys(p.dependencies||{}).length);console.log('devDependencies key present:', 'devDependencies' in p, '| count:', Object.keys(p.devDependencies||{}).length);console.log('optional/peer/bundled:', ['optionalDependencies','peerDependencies','bundleDependencies','bundledDependencies'].filter(k=>k in p).join(',')||'none');console.log('scripts:', JSON.stringify(p.scripts))"
  echo '$ package-lock.json packages'; node -e "const l=require('./package-lock.json');console.log(Object.keys(l.packages||{}))"
  echo '$ node bench/scripts/imports.mjs src/   (all import specifiers)'; node "$HERE/imports.mjs" "$REPO/src"
  echo '$ grep for require( in src/'; grep -n 'require(' src/*.js || echo '(none)'
} > "$BENCH_OUT/03-code-size.txt" 2>&1

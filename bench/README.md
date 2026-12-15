# bench

Reproducible measurements of agent-memory, run against this checkout (the directory above
`bench/`). Each number in the generated `RESULTS.md` comes from a raw output file saved next to
it. Each raw CLI capture starts with the exact invocation, cwd and exit code.

## What it measures

| Step | Script | What |
|---|---|---|
| 1 | `scripts/01-env.sh` | Node and SQLite versions, OS, CPU, commit, `git describe`, package version |
| 2 | `scripts/02-tests.sh` | `npm test` (tests, pass, fail, duration) and the PII eval lines |
| 3 | `scripts/03-size.sh` | modules and lines in `src/`, dependencies, every import specifier |
| 4 | `scripts/04-rebuild.mjs` | rebuild invariant: delete `index.db`, run `index`, compare 17 query outputs and the database bytes |
| 5 | `scripts/05-tiers.mjs`, `05b-tree-overcap.mjs` | context cost of each tier (recall/remember descriptions, tree, brief, get) at N = 10, 50, 200, 1000 notes, and the tree when constraints alone exceed its line cap |
| 6 | `scripts/06-budget.mjs` | `get` budget on the hub note, checked against an independent BFS over the markdown (no SQLite) |
| 7 | `scripts/07-latency.mjs` | wall time per CLI call: 2 warm-up runs, then 30 measured runs (`RUNS=` to change) |
| 8 | `scripts/08-staleness.sh` | staleness annotation, doctor review flag and capture-gap thresholds, at k commits after capture |
| 9 | `scripts/09-redaction.mjs` | the 14 documented secret classes, plus probes for secrets in `source`, `repos`, `id` and an edge `dst`. Each probe reports whether the raw value reached any file in the store |
| 10 | `scripts/10-source-fingerprint.mjs` | sha256 of every file in `src/` and `skills/`, plus one combined hash, so a tree can be compared with a published npm tarball |

The notes are synthetic and come from a deterministic generator (`scripts/gen-notes.mjs`, seed 42).
`scripts/build-store.sh` writes them through the CLI from inside synthetic git repos. The
secret values in step 9 are fake.

## How to run

```
bench/run-all.sh
```

Optional environment:

- `BENCH_WORK`: an absolute directory for stores, the fake home, tmp files and synthetic git repos.
  Defaults to a fresh `mktemp -d`. It must not already contain `stores/`.
- `BENCH_OUT`: where raw outputs and the generated `RESULTS.md` go. Defaults to `$BENCH_WORK/out`.
  It must not already hold results.
- `RUNS`: measured runs per latency command (default 30).

Delete `BENCH_WORK` when you are done. The scripts never delete anything.

## Safety

- Every CLI call runs `node src/bin.js` under `env -i`. HOME, TMPDIR, `AGENT_MEMORY_HOME`,
  `AGENT_MEMORY_SKILLS_HOME` all point inside `BENCH_WORK`, and `AGENT_MEMORY_ENGAGEMENT` is
  set to `default`. The wrappers refuse any store outside `$BENCH_WORK/stores`.
- `setup`, install, update and uninstall are never run. The repository is only read, apart from
  running `npm test`.
- Before and after the run, `scripts/fingerprint.mjs` records path, size and mtime (via
  `lstat`) for everything under the real `~/.agents` and the agent skill and prompt directories.
  It reads no file contents. The full listings stay in `BENCH_WORK`. `BENCH_OUT` gets only
  the diff and a summary (`99-fingerprint-*.txt`).
- `git status --porcelain` is saved before and after the run.

## Requirements

- Node >= 22.16 (for `node:sqlite`), git, bash. Nothing else: no npm packages.
- macOS or Linux.

## Runtime and variance

A full run took 81 s on an Apple M4 laptop (Node 26, macOS). Most of that time goes to the
latency step and the N=1000 stores. Results vary by machine. Latency depends on CPU, disk, Node
version and background load. Sizes, counts and thresholds should not change between runs of the
same source tree. The exceptions are the index.db hashes and differing-byte counts in the rebuild
step, which change from run to run (the query outputs do not).

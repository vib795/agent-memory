// Shared paths and the sandboxed environment for every CLI call (mirrors am.sh).
//
// REPO is this checkout (two levels up from this file). All work (stores, fake home, tmp,
// synthetic git repos) lives under BENCH_WORK; raw outputs go to BENCH_OUT. Both are set by
// bench/run-all.sh. Nothing here reads or writes the real ~/.agents or any agent config dir.
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(here, '..', '..');
export const BIN = `${REPO}/src/bin.js`;
export const SCRIPTS = here;

function absDir(name, fallback) {
  const v = process.env[name] || fallback;
  if (!v || !v.startsWith('/')) throw new Error(`${name} must be an absolute path; run bench/run-all.sh`);
  if (!existsSync(v)) mkdirSync(v, { recursive: true });
  return realpathSync(v);
}
export const WORK = absDir('BENCH_WORK');
export const OUT = absDir('BENCH_OUT', `${WORK}/out`);
export const STORES = `${WORK}/stores`;
export const FAKEHOME = `${WORK}/fakehome`;
export const TMP = `${WORK}/tmp`;
export const REPOS = `${WORK}/repos`;
for (const d of [STORES, FAKEHOME, TMP, REPOS]) mkdirSync(d, { recursive: true });
// The directories of node and git (as found by run-all.sh) first, so the node that passed the
// version check is the one that runs; then the system directories.
const extra = [dirname(process.execPath), process.env.BENCH_GIT ? dirname(process.env.BENCH_GIT) : null].filter(Boolean);
export const PATH = [...extra, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');

export function amEnv(store) {
  const s = resolve(store);
  if (!s.startsWith(`${STORES}/`)) throw new Error(`refusing store outside ${STORES}: ${store}`);
  // Physical containment too: the nearest existing ancestor must resolve inside STORES.
  let p = s;
  while (!existsSync(p)) p = dirname(p);
  if (!`${realpathSync(p)}/`.startsWith(`${realpathSync(STORES)}/`)) throw new Error(`refusing store that resolves outside ${STORES}: ${store}`);
  return {
    PATH,
    HOME: FAKEHOME, TMPDIR: TMP, LANG: 'C.UTF-8',
    AGENT_MEMORY_HOME: s, AGENT_MEMORY_ENGAGEMENT: 'default', AGENT_MEMORY_SKILLS_HOME: FAKEHOME,
    GIT_CONFIG_NOSYSTEM: '1', NODE_NO_WARNINGS: '1',
  };
}
export const gitEnv = {
  PATH, HOME: FAKEHOME, GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Synthetic Author', GIT_AUTHOR_EMAIL: 'author@example.com',
  GIT_COMMITTER_NAME: 'Synthetic Author', GIT_COMMITTER_EMAIL: 'author@example.com',
};
// Paths in saved headers are written relative to $BENCH_WORK / <repo> so raw files are portable.
export const portable = (s) => s.split(WORK).join('$BENCH_WORK').split(REPO).join('<repo>');

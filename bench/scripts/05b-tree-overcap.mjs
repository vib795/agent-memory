// Measurement 5b: the Tier-2 tree cap when constraints alone exceed it.
// `tree --repo` with no value scopes to every repo (1000 notes, 102 constraints) on the N=1000 tier store.
import { am } from './lib.mjs';
import { writeFileSync } from 'node:fs';
import { OUT, REPOS, STORES } from './env.mjs';
const store = `${STORES}/tier-1000`, cwd = `${REPOS}/base-1000/orders-api`;
const t = am(store, cwd, ['tree', '--repo'], `${OUT}/05-tiers/N1000-tree-allrepos-capped.txt`);
const j = JSON.parse(am(store, cwd, ['tree', '--repo', '--json'], `${OUT}/05-tiers/N1000-tree-allrepos-capped-json.txt`).stdout);
const lines = t.stdout.replace(/\n$/, '').split('\n');
const s = JSON.stringify({ stdout_lines: lines.length, stdout_bytes: Buffer.byteLength(t.stdout), total: j.total, shown: j.shown, omitted: j.omitted.length, overCap: j.overCap,
  constraints_shown: j.lines.filter((l) => l.type === 'constraint').length, non_constraints_shown: j.lines.filter((l) => l.type !== 'constraint').length, cap: j.cap,
  footer_lines: lines.filter((l) => /not shown|captured|exceed/.test(l)) }, null, 2);
writeFileSync(`${OUT}/05-tiers/N1000-tree-allrepos-capped-summary.json`, `${s}\n`);
console.log(s);

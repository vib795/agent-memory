// Measurement 5: context cost by tier at N = 10, 50, 200, 1000.
// Each N runs on a fresh copy (stores/tier-N) of the base store, from inside the synthetic
// orders-api repo, so tree/brief are scoped to orders-api (+ global notes) as an agent would see.
import { cpSync, existsSync, writeFileSync } from 'node:fs';
import { am, approxTokens } from './lib.mjs';
import { OUT as RAW, REPOS, STORES } from './env.mjs';

const OUT = `${RAW}/05-tiers`;
const rows = [];
for (const n of [10, 50, 200, 1000]) {
  const store = `${STORES}/tier-${n}`;
  if (existsSync(store)) throw new Error(`${store} exists; stores must be fresh`);
  cpSync(`${STORES}/base-${n}`, store, { recursive: true });
  const cwd = `${REPOS}/base-${n}/orders-api`;

  const c = am(store, cwd, ['compact', '--json'], `${OUT}/N${n}-compact-json.txt`);
  const cj = JSON.parse(c.stdout);
  const treeT = am(store, cwd, ['tree'], `${OUT}/N${n}-tree.txt`);
  const treeJ = JSON.parse(am(store, cwd, ['tree', '--json'], `${OUT}/N${n}-tree-json.txt`).stdout);
  const treeAll = am(store, cwd, ['tree', '--all'], `${OUT}/N${n}-tree-all.txt`);
  const brief = am(store, cwd, ['brief'], `${OUT}/N${n}-brief.txt`);
  const get1 = am(store, cwd, ['get', 'platform-overview'], `${OUT}/N${n}-get-hub-depth1.txt`);
  const get1J = JSON.parse(am(store, cwd, ['get', 'platform-overview', '--json'], `${OUT}/N${n}-get-hub-depth1-json.txt`).stdout);
  const get2 = am(store, cwd, ['get', 'platform-overview', '--depth', '2'], `${OUT}/N${n}-get-hub-depth2.txt`);
  const get2J = JSON.parse(am(store, cwd, ['get', 'platform-overview', '--depth', '2', '--json'], `${OUT}/N${n}-get-hub-depth2-json.txt`).stdout);

  const treeLines = treeT.stdout.replace(/\n$/, '').split('\n');
  rows.push({
    N: n,
    t1_recall_chars: cj.digest.length, t1_recall_bytes: Buffer.byteLength(cj.digest), t1_recall_tok: approxTokens(cj.digest.length),
    t1_remember_chars: cj.nudge.length, t1_remember_bytes: Buffer.byteLength(cj.nudge), t1_remember_tok: approxTokens(cj.nudge.length),
    t1_recall_text: cj.digest, t1_remember_text: cj.nudge,
    t2_tree_bytes: Buffer.byteLength(treeT.stdout), t2_tree_chars: treeT.stdout.length, t2_tree_tok: approxTokens(treeT.stdout.length),
    t2_tree_lines: treeLines.length, t2_tree_total_in_scope: treeJ.total, t2_tree_shown: treeJ.shown,
    t2_tree_omitted_ids: treeJ.omitted.length, t2_tree_overCap: treeJ.overCap ?? false,
    t2_tree_constraints_shown: treeJ.lines.filter((l) => l.type === 'constraint').length,
    t2_tree_constraints_omitted: treeJ.omitted.filter((l) => l.type === 'constraint').length,
    t2_tree_footer: treeLines.filter((l) => /not shown|captured|exceed/.test(l)),
    t2_tree_all_bytes: Buffer.byteLength(treeAll.stdout),
    t2_brief_bytes: Buffer.byteLength(brief.stdout), t2_brief_tok: approxTokens(brief.stdout.length),
    t3_get_d1_bytes: Buffer.byteLength(get1.stdout), t3_get_d1_tok: approxTokens(get1.stdout.length),
    t3_get_d1_body_bytes: get1J.bytes, t3_get_d1_kept: get1J.nodes.length, t3_get_d1_omitted: get1J.omitted.length, t3_get_d1_overBudget: get1J.overBudget,
    t3_get_d2_bytes: Buffer.byteLength(get2.stdout), t3_get_d2_tok: approxTokens(get2.stdout.length),
    t3_get_d2_body_bytes: get2J.bytes, t3_get_d2_kept: get2J.nodes.length, t3_get_d2_omitted: get2J.omitted.length, t3_get_d2_overBudget: get2J.overBudget,
  });
}
writeFileSync(`${OUT}/summary.json`, JSON.stringify(rows, null, 2));
const cols = Object.keys(rows[0]).filter((k) => !/_text$|footer/.test(k));
const tsv = [cols.join('\t'), ...rows.map((r) => cols.map((k) => r[k]).join('\t'))].join('\n');
writeFileSync(`${OUT}/summary.tsv`, `${tsv}\n`);
console.log(tsv);
for (const r of rows) console.log(`N=${r.N} tree footer: ${JSON.stringify(r.t2_tree_footer)}\n  recall: ${r.t1_recall_text}\n  remember: ${r.t1_remember_text}`);

// Measurement 6: retrieval budget on the hub node (platform-overview).
// For N=200 and N=1000, run `get platform-overview --depth D [--budget B]` for several budgets,
// plus the config.json route (getBudgetBytes), and compare against an INDEPENDENT neighbourhood
// computed here from the markdown files (undirected BFS over frontmatter edges, no SQLite).
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { am } from './lib.mjs';
import { OUT as RAW, REPOS, STORES } from './env.mjs';

const OUT = `${RAW}/06-budget`;

function loadNotes(store) {
  const notes = new Map();
  for (const type of ['system', 'decision', 'convention', 'constraint']) {
    const dir = `${store}/notes/${type}`;
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.md'))) {
      const text = readFileSync(`${dir}/${f}`, 'utf8');
      const fm = text.split('\n---\n')[0];
      const id = fm.match(/^id: (.+)$/m)[1].trim();
      const edges = [...fm.matchAll(/^ {2}- rel: (\S+)\n {4}dst: (\S+)$/gm)].map((m) => ({ rel: m[1], dst: m[2] }));
      const body = text.slice(text.indexOf('\n---\n', 4) + 5).replace(/^\n/, '');
      notes.set(id, { id, type, edges, body });
    }
  }
  return notes;
}
function hood(notes, root, depth) {
  const adj = new Map([...notes.keys()].map((k) => [k, new Set()]));
  for (const n of notes.values()) for (const e of n.edges) {
    if (!adj.has(e.dst)) continue;
    adj.get(n.id).add(e.dst); adj.get(e.dst).add(n.id);
  }
  const dist = new Map([[root, 0]]);
  let frontier = [root];
  for (let d = 1; d <= depth; d++) {
    const next = [];
    for (const u of frontier) for (const v of adj.get(u)) if (!dist.has(v)) { dist.set(v, d); next.push(v); }
    frontier = next;
  }
  return dist;
}

const rows = [];
for (const n of [200, 1000]) {
  const store = `${STORES}/budget-${n}`;
  if (existsSync(store)) throw new Error(`${store} exists`);
  cpSync(`${STORES}/base-${n}`, store, { recursive: true });
  const cwd = `${REPOS}/base-${n}/orders-api`;
  const notes = loadNotes(store);
  for (const depth of [1, 2]) {
    const h = hood(notes, 'platform-overview', depth);
    const hoodIds = [...h.keys()];
    const hoodConstraints = hoodIds.filter((id) => notes.get(id).type === 'constraint');
    const hoodBodyBytes = hoodIds.reduce((s, id) => s + Buffer.byteLength(notes.get(id).body.trimEnd()), 0);
    const constraintBodyBytes = hoodConstraints.reduce((s, id) => s + Buffer.byteLength(notes.get(id).body.trimEnd()), 0)
      + (notes.get('platform-overview').type === 'constraint' ? 0 : Buffer.byteLength(notes.get('platform-overview').body.trimEnd()));
    for (const budget of [null, 16384, 65536, 1048576]) {
      const args = ['get', 'platform-overview', '--depth', String(depth), ...(budget ? ['--budget', String(budget)] : [])];
      const tag = `N${n}-d${depth}-${budget ?? 'default'}`;
      const txt = am(store, cwd, args, `${OUT}/${tag}.txt`);
      const j = JSON.parse(am(store, cwd, [...args, '--json'], `${OUT}/${tag}-json.txt`).stdout);
      const keptIds = new Set(j.nodes.map((x) => x.id));
      const omittedIds = new Set(j.omitted.map((x) => x.id));
      const constraintsKept = hoodConstraints.filter((id) => keptIds.has(id)).length;
      const accounted = hoodIds.every((id) => keptIds.has(id) || omittedIds.has(id)) && keptIds.size + omittedIds.size === hoodIds.length;
      const omittedLine = txt.stdout.split('\n').find((l) => /nodes omitted for budget/.test(l)) || '';
      const omittedIdsInText = omittedLine ? omittedLine.split(': ')[1].split(', ').length : 0;
      rows.push({
        N: n, depth, budget: budget ?? 'default(8192)',
        hood_nodes_independent: hoodIds.length, hood_constraints_independent: hoodConstraints.length,
        hood_body_bytes_independent: hoodBodyBytes, root_plus_constraint_body_bytes: constraintBodyBytes,
        kept: keptIds.size, omitted: omittedIds.size, omitted_ids_printed_in_text: omittedIdsInText,
        constraints_in_output: constraintsKept, constraints_dropped: hoodConstraints.length - constraintsKept,
        omitted_constraint_count: j.omitted.filter((x) => x.type === 'constraint').length,
        every_hood_id_kept_or_reported: accounted,
        body_bytes_reported: j.bytes, overBudget: j.overBudget, stdout_bytes: Buffer.byteLength(txt.stdout),
        overbudget_note: txt.stdout.split('\n').find((l) => /^Note: /.test(l)) || '',
      });
    }
  }
  // Config route: getBudgetBytes in the store's config.json.
  writeFileSync(`${store}/config.json`, `${JSON.stringify({ getBudgetBytes: 65536 }, null, 2)}\n`);
  const cfgJ = JSON.parse(am(store, cwd, ['get', 'platform-overview', '--depth', '2', '--json'], `${OUT}/N${n}-d2-config65536-json.txt`).stdout);
  rows.push({ N: n, depth: 2, budget: 'config.json getBudgetBytes=65536', kept: cfgJ.nodes.length, omitted: cfgJ.omitted.length, body_bytes_reported: cfgJ.bytes, overBudget: cfgJ.overBudget });
}
writeFileSync(`${OUT}/summary.json`, JSON.stringify(rows, null, 2));
const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => k !== 'overbudget_note');
const tsv = [cols.join('\t'), ...rows.map((r) => cols.map((k) => r[k] ?? '').join('\t'))].join('\n');
writeFileSync(`${OUT}/summary.tsv`, `${tsv}\n`);
console.log(tsv);
for (const r of rows) if (r.overbudget_note) console.log(`N=${r.N} d=${r.depth} b=${r.budget}: ${r.overbudget_note}`);

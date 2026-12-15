// Measurement 4: the rebuild invariant ("delete index.db, run index, identical query output";
// README additionally says "rebuilds it byte-identically").
// For N=200 and N=1000, on a fresh copy of the base store:
//   warm pass (so `accessed` is already today) -> pass A -> move index.db aside (not deleted)
//   -> `index` -> pass B -> diff A vs B; compare old/new index.db bytes and logical dumps;
//   then two further fresh rebuilds (R1, R2) to test whether fresh rebuilds are byte-identical
//   to each other.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { am } from './lib.mjs';
import { OUT as RAW, REPOS, SCRIPTS, STORES } from './env.mjs';

const OUT = `${RAW}/04-rebuild`;
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
function notesHash(store) {
  const h = createHash('sha256');
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = `${d}/${e.name}`;
      if (e.isDirectory()) walk(p); else { h.update(p.slice(store.length)); h.update(readFileSync(p)); }
    }
  };
  walk(`${store}/notes`);
  return h.digest('hex');
}
const dbFiles = (store) => readdirSync(store).filter((f) => f.startsWith('index.db'));
function moveDbAside(store, dest) {
  mkdirSync(dest, { recursive: true });
  for (const f of dbFiles(store)) renameSync(`${store}/${f}`, `${dest}/${f}`);
}
const dump = (file, to) => {
  const d = execFileSync(process.execPath, [`${SCRIPTS}/dump-db.mjs`, file], { encoding: 'utf8', maxBuffer: 1 << 28 });
  writeFileSync(to, d);
  return d;
};

// Byte-level and logical comparison of two index.db files (replaces `cmp -l | wc -l` and `diff`).
const dbDiff = [];
function compareDbs(n, a, b, dumpA, dumpB) {
  let differing = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) differing++;
  const la = dumpA.split('\n'), lb = dumpB.split('\n');
  const lines = [];
  if (la.length === lb.length) {
    for (let i = 0; i < la.length; i++) if (la[i] !== lb[i]) lines.push(`line ${i + 1}:\n< ${la[i]}\n> ${lb[i]}`);
  } else lines.push(`dump line counts differ: ${la.length} vs ${lb.length}`);
  dbDiff.push(`N=${n}: old vs post-delete rebuild\nsizes: ${a.length} / ${b.length} B\nbytes differing (over the common length): ${differing}\nlogical dump differences (${lines.length}):\n${lines.join('\n') || '(none)'}\n`);
  return differing;
}

const report = [];
for (const n of [200, 1000]) {
  const store = `${STORES}/rebuild-${n}`;
  if (existsSync(store)) throw new Error(`${store} exists`);
  cpSync(`${STORES}/base-${n}`, store, { recursive: true });
  const cwd = `${REPOS}/base-${n}/orders-api`;
  const byNum = (num) => readdirSync(`${store}/notes`, { recursive: true }).find((f) => f.endsWith(`-${num}.md`)).split('/').pop().replace(/\.md$/, '');
  const cyc2 = byNum('0025'), cyc3 = byNum('0040');
  const Q = [
    ['tree'], ['tree', '--all'], ['tree', '--json'], ['tree', '--repo', 'billing-svc'],
    ['get', 'platform-overview'], ['get', 'platform-overview', '--depth', '2'], ['get', 'platform-overview', '--depth', '2', '--json'],
    ['get', cyc2, '--depth', '3'], ['get', cyc3, '--depth', '4'], ['get', cyc3, '--depth', '2', '--budget', '1500'],
    ['search', 'retry'], ['search', 'dead-letter', 'queue'], ['search', 'postgres', '--limit', '50'],
    ['search', 'incidents', '--json'], ['search', 'secrets'], ['brief'], ['brief', '--json'],
  ];
  const runPass = (label) => Q.map((args, i) => {
    const r = am(store, cwd, args, label ? `${OUT}/N${n}/${label}/q${String(i).padStart(2, '0')}.txt` : null);
    return { args, exit: r.status, out: r.stdout + '\u0000' + r.stderr };
  });
  runPass(null); // warm: stamps accessed=today once, so later passes do not change notes
  const A = runPass('A');
  const notesA = notesHash(store);
  const oldDir = `${STORES}/rebuild-${n}-olddb`;
  moveDbAside(store, oldDir);
  const idx = am(store, cwd, ['index'], `${OUT}/N${n}/index-after-delete.txt`);
  const newDbFilesAfterIndex = dbFiles(store);
  const newDbBytes = readFileSync(`${store}/index.db`);
  const B = runPass('B');
  const notesB = notesHash(store);
  const diffs = A.map((a, i) => (a.out === B[i].out && a.exit === B[i].exit ? null : a.args.join(' '))).filter(Boolean);

  const oldDb = readFileSync(`${oldDir}/index.db`);
  const dOld = dump(`${oldDir}/index.db`, `${OUT}/N${n}/dump-old.txt`);
  const dNew = dump(`${store}/index.db`, `${OUT}/N${n}/dump-new.txt`);
  const bytesDiffering = compareDbs(n, oldDb, newDbBytes, dOld, dNew);

  // Two more fresh rebuilds from the same markdown, byte-compared with each other.
  const fresh = [];
  for (const k of [1, 2]) {
    moveDbAside(store, `${STORES}/rebuild-${n}-aside-${k}`);
    am(store, cwd, ['index'], `${OUT}/N${n}/index-fresh-R${k}.txt`);
    fresh.push({ k, bytes: readFileSync(`${store}/index.db`), files: dbFiles(store) });
    dump(`${store}/index.db`, `${OUT}/N${n}/dump-fresh-R${k}.txt`);
  }
  const r = {
    N: n,
    queries: Q.length,
    query_outputs_identical_A_vs_B: diffs.length === 0, differing_queries: diffs,
    index_command_output: idx.stdout.trim(), index_exit: idx.status,
    notes_unchanged_by_rebuild: notesA === notesB,
    db_files_before: readdirSync(oldDir), db_files_after_index: newDbFilesAfterIndex,
    old_db_bytes: oldDb.length, new_db_bytes: newDbBytes.length,
    old_vs_new_db_sha256: [sha(oldDb), sha(newDbBytes)], old_vs_new_db_byte_identical: sha(oldDb) === sha(newDbBytes), old_vs_new_bytes_differing: bytesDiffering,
    old_vs_new_logical_dump_identical: dOld === dNew,
    fresh_R1_vs_R2_db_byte_identical: sha(fresh[0].bytes) === sha(fresh[1].bytes),
    fresh_R1_R2_sha256: fresh.map((f) => sha(f.bytes)), fresh_R1_R2_bytes: fresh.map((f) => f.bytes.length),
    fresh_vs_post_delete_rebuild_byte_identical: sha(fresh[0].bytes) === sha(newDbBytes),
  };
  report.push(r);
}
writeFileSync(`${OUT}/db-diff.txt`, dbDiff.join('\n'));
writeFileSync(`${OUT}/summary.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

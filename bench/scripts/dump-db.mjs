// Logical dump of an index.db: schema, user_version, every table's rows in rowid order
// (FTS5 shadow tables included). Usage: node dump-db.mjs <index.db> > dump.txt
// Opens a private copy so the original file is not touched.
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync } from 'node:fs';
const src = process.argv[2];
const copy = `${src}.dumpcopy-${process.pid}`;
copyFileSync(src, copy);
for (const ext of ['-wal', '-shm']) if (existsSync(src + ext)) copyFileSync(src + ext, copy + ext);
const db = new DatabaseSync(copy);
const out = [];
out.push(`user_version ${db.prepare('PRAGMA user_version').get().user_version}`);
out.push(`journal_mode ${db.prepare('PRAGMA journal_mode').get().journal_mode}`);
const objs = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all();
for (const o of objs) out.push(`schema ${JSON.stringify(o)}`);
for (const o of objs.filter((o) => o.type === 'table' && !/^sqlite_/.test(o.name))) {
  let rows;
  try {
    rows = db.prepare(`SELECT rowid AS __rowid, * FROM "${o.name}" ORDER BY rowid`).all();
  } catch {
    rows = db.prepare(`SELECT * FROM "${o.name}"`).all(); // WITHOUT ROWID shadow tables
  }
  out.push(`table ${o.name} rows=${rows.length}`);
  for (const r of rows) {
    out.push(`${o.name}\t${JSON.stringify(r, (k, v) => (v instanceof Uint8Array ? `blob:${Buffer.from(v).toString('hex')}` : typeof v === 'bigint' ? v.toString() : v))}`);
  }
}
db.close();
process.stdout.write(`${out.join('\n')}\n`);
import('node:fs').then(({ rmSync }) => { for (const e of ['', '-wal', '-shm']) rmSync(copy + e, { force: true }); });

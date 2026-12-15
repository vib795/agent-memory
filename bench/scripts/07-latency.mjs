// Measurement 7: wall-clock latency per CLI invocation (process spawn + Node start-up +
// module load + command), at N=200 and N=1000. 2 warm-up runs then RUNS measured runs per
// command, sequential, timed in the parent with process.hrtime around spawnSync.
// p95 is nearest-rank: sorted[ceil(0.95*n)-1].
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { am } from './lib.mjs';
import { OUT as RAW, REPOS, STORES, TMP } from './env.mjs';

const RUNS = Number(process.env.RUNS || 30);
if (!Number.isInteger(RUNS) || RUNS < 1) throw new Error(`RUNS must be a positive integer (got ${process.env.RUNS})`);
const OUT = `${RAW}/07-latency`;
mkdirSync(OUT, { recursive: true });
const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.max(0, Math.ceil(p * s.length) - 1)];
  return { n: s.length, min: s[0], median: s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2, p95: q(0.95), max: s[s.length - 1] };
};
const r2 = (x) => Math.round(x * 100) / 100;

const rows = [];
const samples = {};
// Baselines: bare Node start-up, and the CLI's --version (loads the full module graph incl. node:sqlite).
{
  const ts = [];
  for (let i = 0; i < RUNS + 2; i++) {
    const t0 = process.hrtime.bigint();
    spawnSync(process.execPath, ['-e', '0']);
    if (i >= 2) ts.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  samples['baseline node -e 0'] = ts;
  rows.push({ N: '-', command: 'node -e 0 (bare start-up)', ...stats(ts) });
}
for (const n of [200, 1000]) {
  const store = `${STORES}/lat-${n}`;
  if (existsSync(store)) throw new Error(`${store} exists`);
  cpSync(`${STORES}/base-${n}`, store, { recursive: true });
  const cwd = `${REPOS}/base-${n}/orders-api`;
  const tmp = `${TMP}/lat-${n}`;
  mkdirSync(tmp, { recursive: true });
  let w = 0;
  const mkWrite = () => {
    const f = `${tmp}/w${w}.json`;
    writeFileSync(f, JSON.stringify({ id: `latency-probe-${String(w).padStart(3, '0')}`, type: 'decision', title: `Latency probe decision ${w}`, body: `We chose option ${w} for the latency probe because it is synthetic. Anchor: src/probe.ts:${w}.`, repos: ['orders-api'], edges: [{ rel: 'depends-on', dst: 'platform-overview' }] }));
    w++;
    return ['write', '--from-json', f];
  };
  const cmds = [
    ['--version', () => ['--version']],
    ['get platform-overview', () => ['get', 'platform-overview']],
    ['get platform-overview --depth 2', () => ['get', 'platform-overview', '--depth', '2']],
    ['search retry', () => ['search', 'retry']],
    ['tree', () => ['tree']],
    ['index (rebuild)', () => ['index']],
    ['compact', () => ['compact']],
    ['write (1 new note)', mkWrite],
  ];
  for (const [label, argsFn] of cmds) {
    const ts = [];
    let lastOut = null;
    for (let i = 0; i < RUNS + 2; i++) {
      const r = am(store, cwd, argsFn(), null);
      if (r.status !== 0) throw new Error(`${label} failed: ${r.stderr}`);
      if (i >= 2) ts.push(r.ms);
      lastOut = r.stdout;
    }
    samples[`N${n} ${label}`] = ts;
    writeFileSync(`${OUT}/N${n}-${label.replace(/[^a-z0-9]+/gi, '_')}-last-output.txt`, lastOut);
    rows.push({ N: n, command: label, ...stats(ts) });
  }
  const final = am(store, cwd, ['index'], `${OUT}/N${n}-final-index.txt`);
  rows.push({ N: n, command: `(store size after the write runs: ${final.stdout.trim()})` });
}
writeFileSync(`${OUT}/samples.json`, JSON.stringify(samples, null, 1));
writeFileSync(`${OUT}/summary.json`, JSON.stringify(rows, null, 2));
const lines = ['N\tcommand\truns\tmin_ms\tmedian_ms\tp95_ms\tmax_ms',
  ...rows.map((r) => [r.N, r.command, r.n ?? '', r.min != null ? r2(r.min) : '', r.median != null ? r2(r.median) : '', r.p95 != null ? r2(r.p95) : '', r.max != null ? r2(r.max) : ''].join('\t'))];
writeFileSync(`${OUT}/summary.tsv`, `${lines.join('\n')}\n`);
console.log(lines.join('\n'));

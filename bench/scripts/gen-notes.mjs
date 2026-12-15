// Deterministic synthetic note generator. Usage: node gen-notes.mjs <N> [seed] > notes.json
// Realistic-but-synthetic engineering knowledge: four types (10% constraint, 25% decision,
// 25% convention, 40% system), three repos + ~10% global notes, one hub node
// (`platform-overview`, ~15% of notes depend on it), 0-3 random typed edges per note, and
// contradicts 2-cycles (every 25th note) and 3-cycles (every 40th note).
// Content deliberately avoids every redaction pattern (no IPs, hosts, key=value secrets).
const N = Number(process.argv[2]);
const SEED = Number(process.argv[3] ?? 42);
if (!Number.isInteger(N) || N < 1) throw new Error('N required');

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(SEED);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

const SUBJECTS = ['order webhook', 'payment retry', 'invoice export', 'auth middleware', 'session store',
  'feature flag loader', 'rate limiter', 'audit log', 'search indexer', 'email dispatcher', 'cache warmer',
  'tenant router', 'pdf renderer', 'schema migration', 'refund workflow', 'inventory sync', 'tax calculator',
  'notification fanout', 'report scheduler', 'currency converter', 'graphql gateway', 'blob uploader',
  'config loader', 'health probe', 'queue consumer', 'price engine', 'coupon validator', 'ledger writer'];
const TECH = ['postgres', 'redis', 'kafka', 'sqs', 'node 22', 'express', 'fastify', 'prisma', 'opentelemetry',
  'terraform', 'github actions', 'docker', 'kubernetes', 'nginx', 'jest', 'vitest', 'pnpm', 'zod'];
const FILES = ['src/orders/webhook.ts', 'src/billing/retry.ts', 'src/auth/middleware.ts', 'lib/queue/consumer.js',
  'src/report/scheduler.ts', 'infra/main.tf', 'src/flags/loader.ts', 'src/ledger/writer.ts', 'src/tax/calc.ts'];

const TYPE_TEXT = {
  system: [
    (s, t) => `The ${s} reads from ${t} and writes its results back in one transaction.`,
    (s, t) => `Requests to the ${s} pass through ${t} before reaching the handler.`,
    (s, t) => `The ${s} keeps an in-process cache that is rebuilt from ${t} on startup.`,
    (s, t) => `Failures in the ${s} are retried three times with exponential backoff before landing in the dead-letter queue backed by ${t}.`,
  ],
  decision: [
    (s, t) => `We chose ${t} for the ${s} because the alternative needed a second deployment pipeline.`,
    (s, t) => `The ${s} moved to ${t} after the load test showed the previous design could not hold peak traffic.`,
    (s, t) => `Rejected option: running the ${s} as a cron job, because missed runs were invisible. ${t} gives us visibility instead.`,
  ],
  convention: [
    (s, t) => `Every change to the ${s} ships behind a flag and is removed within two sprints.`,
    (s, t) => `Tests for the ${s} use ${t} and must not touch the network.`,
    (s, t) => `Log lines from the ${s} carry the request id as the first field so they can be joined in ${t}.`,
  ],
  constraint: [
    (s) => `The ${s} must not call external services from the request path; compliance forbids it.`,
    (s) => `Production changes to the ${s} need a second reviewer from the platform team.`,
    (s, t) => `The ${s} cannot use ${t} features newer than the version pinned by the platform image.`,
  ],
};
const FILLER = [
  'This was confirmed by reading the code and by a run in staging.',
  'The behavior is easy to miss because the default configuration hides it.',
  'Anyone changing this should check the dashboards for a full day afterwards.',
  'Two incidents last quarter were traced back to forgetting this.',
  'There is a unit test that pins this behavior; do not delete it.',
  'The original ticket has more history, but the summary above is what matters.',
  'Onboarding docs do not mention this yet.',
  'The rule applies to every environment, including local development.',
];

function typeFor() {
  const r = rnd();
  return r < 0.10 ? 'constraint' : r < 0.35 ? 'decision' : r < 0.60 ? 'convention' : 'system';
}
function reposFor() {
  const r = rnd();
  return r < 0.60 ? ['orders-api'] : r < 0.80 ? ['billing-svc'] : r < 0.90 ? ['web-portal'] : [];
}
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const notes = [];
notes.push({
  id: 'platform-overview', type: 'system', title: 'Platform overview: how the orders platform fits together',
  body: 'The orders platform is a set of services behind one gateway. ' + FILLER.slice(0, 4).join(' ') +
    ` See ${FILES[0]} for the entry point.`,
  repos: ['orders-api'], edges: [],
});
for (let i = 1; i < N; i++) {
  const type = typeFor();
  const s = pick(SUBJECTS), t = pick(TECH);
  const sentences = [pick(TYPE_TEXT[type])(s, t)];
  const extra = int(1, 7);
  for (let k = 0; k < extra; k++) sentences.push(pick(FILLER));
  sentences.push(`Anchor: ${pick(FILES)}:${int(10, 400)}.`);
  const num = String(i).padStart(4, '0');
  const repos = reposFor();
  notes.push({
    id: `${slug(s)}-${type}-${num}`,
    type,
    title: `${s[0].toUpperCase()}${s.slice(1)} ${type} note ${num}`,
    body: sentences.join(' '),
    repos,
    ...(repos.length ? {} : { scope: 'global' }),
    edges: [],
  });
}
const RELS = ['depends-on', 'applies-to', 'evidence-for'];
const addEdge = (a, rel, b) => {
  if (a === b || a >= N || b >= N) return;
  if (!notes[a].edges.some((e) => e.rel === rel && e.dst === notes[b].id)) notes[a].edges.push({ rel, dst: notes[b].id });
};
for (let i = 1; i < N; i++) {
  if (rnd() < 0.15) addEdge(i, 'depends-on', 0); // hub
  const k = int(0, 3);
  for (let j = 0; j < k; j++) addEdge(i, pick(RELS), Math.floor(rnd() * N));
}
for (let i = 25; i + 1 < N; i += 25) { addEdge(i, 'contradicts', i + 1); addEdge(i + 1, 'contradicts', i); }
for (let i = 40; i + 2 < N; i += 40) { addEdge(i, 'contradicts', i + 1); addEdge(i + 1, 'contradicts', i + 2); addEdge(i + 2, 'contradicts', i); }
if (N >= 6 && N < 41) {
  addEdge(1, 'contradicts', 2); addEdge(2, 'contradicts', 1);
  addEdge(3, 'contradicts', 4); addEdge(4, 'contradicts', 5); addEdge(5, 'contradicts', 3);
}
process.stdout.write(JSON.stringify(notes, null, 1));

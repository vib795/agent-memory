import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The store path is resolved when config.js is first imported, so it has to be set
// before any dynamic import below. Every test file gets its own throwaway store.
const ROOT = mkdtempSync(join(tmpdir(), 'agent-memory-unit-'));
process.env.AGENT_MEMORY_HOME = ROOT;
process.on('exit', () => rmSync(ROOT, { recursive: true, force: true }));

const { validateNode, ValidationError } = await import('../src/schema.js');
const { redact, redactNode } = await import('../src/redact.js');
const store = await import('../src/store.js');
const { toPromptFile } = await import('../src/promptfile.js');
const { loadConfig, saveConfig, DEFAULTS } = await import('../src/config.js');

/**
 * assert.throws returns undefined, so it cannot be used to inspect the error. These
 * tests care about the full error list, not just that something was thrown.
 */
function caught(fn, type) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof type, `expected ${type.name}, got ${err?.name}`);
    return err;
  }
  assert.fail(`expected ${type.name} to be thrown`);
}

const base = {
  id: 'auth-service',
  type: 'system',
  title: 'Auth uses sessions',
  body: 'Sessions live in Postgres.',
  repos: ['repo-a'],
};

// --- schema -----------------------------------------------------------------

test('validateNode accepts a well-formed node and fills defaults', () => {
  const n = validateNode({ ...base });
  assert.equal(n.scope, 'repo');
  assert.equal(n.confidence, 'observed');
  assert.equal(n.source, 'manual');
  assert.equal(n.supersedes, null);
  assert.deepEqual(n.edges, []);
});

test('validateNode reports every error at once, not just the first', () => {
  // Each retry costs the user a premium request, so one round trip has to be enough
  // to fix everything that is wrong.
  const err = caught(() => validateNode({ id: 'Bad ID', type: 'nope', title: '', body: '' }), ValidationError);
  assert.equal(err.errors.length, 4);
  assert.match(err.errors.join(' '), /kebab-case/);
  assert.match(err.errors.join(' '), /type must be one of/);
});

test('validateNode rejects a bad edge relation and a bad dst', () => {
  const err = caught(
    () =>
      validateNode({
        ...base,
        edges: [
          { rel: 'causes', dst: 'x' },
          { rel: 'depends-on', dst: 'Bad Id' },
        ],
      }),
    ValidationError,
  );
  assert.equal(err.errors.length, 2);
});

test('validateNode rejects self-reference in both supersedes and edges', () => {
  const a = caught(() => validateNode({ ...base, supersedes: 'auth-service' }), ValidationError);
  assert.match(a.errors.join(' '), /cannot supersede itself/);
  const b = caught(
    () => validateNode({ ...base, edges: [{ rel: 'contradicts', dst: 'auth-service' }] }),
    ValidationError,
  );
  assert.match(b.errors.join(' '), /own node/);
});

test('scope repo with no repos is rejected; empty repos defaults to global', () => {
  assert.throws(() => validateNode({ ...base, repos: [], scope: 'repo' }), ValidationError);
  assert.equal(validateNode({ ...base, repos: [] }).scope, 'global');
});

test('duplicate edges collapse to one', () => {
  const n = validateNode({
    ...base,
    edges: [
      { rel: 'depends-on', dst: 'db' },
      { rel: 'depends-on', dst: 'db' },
    ],
  });
  assert.equal(n.edges.length, 1);
});

// --- redaction ---------------------------------------------------------------

/**
 * Build a credential-shaped fixture at runtime.
 *
 * These values have to match the patterns in redact.js or the tests prove nothing,
 * which also means they match every credential scanner pointed at this repository.
 * A hand-typed fixture already cost one false-positive secret-scanning alert, and
 * "it was only a test file" is not a sentence anyone wants to be reading at the time.
 *
 * Assembling them from a repeated character keeps the coverage and leaves no
 * credential-shaped literal in the source for a scanner, or a reader, to find.
 */
const fake = (prefix, len, char = 'E') => `${prefix}${char.repeat(len)}`;

const SECRETS = [
  ['aws-access-key', `key ${fake('AKIA', 16)} here`],
  ['github-token', fake('ghp_', 36)],
  ['slack-token', fake('xoxb-', 12, '1')],
  ['google-api-key', fake('AIza', 35)],
  ['anthropic-key', fake('sk-ant-api03-', 24)],
  ['jwt', [fake('eyJ', 12), fake('eyJ', 12), fake('S', 20)].join('.')],
  ['bearer-token', `Authorization: ${fake('Bearer ', 32)}`],
  ['connection-string', `postgres://admin:${fake('', 12, 'p')}@db.example.com:5432/app`],
  ['assigned-secret', `password = "${fake('', 20, 'p')}"`],
  ['session-cookie', `JSESSIONID=${fake('', 20, 'A')}`],
  ['private-ip', 'host 10.20.30.40 responds'],
  ['internal-host', 'reachable at billing.internal only'],
];

for (const [kind, text] of SECRETS) {
  test(`redact catches ${kind}`, () => {
    const r = redact(text);
    assert.ok(
      r.findings.some((f) => f.kind === kind),
      `expected ${kind} in ${JSON.stringify(r.findings)}`,
    );
    assert.ok(r.text.includes(`<redacted:${kind}>`));
  });
}

test('redact catches a private key block', () => {
  const r = redact('-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----');
  assert.ok(r.findings.some((f) => f.kind === 'private-key'));
  assert.equal(r.text.trim(), '<redacted:private-key>');
});

test('redact leaves ordinary prose about secrets alone', () => {
  // "the password rotation policy" must survive, or the store cannot hold notes
  // about security conventions, which are exactly the notes worth keeping.
  const r = redact('Follow the password rotation policy and the token refresh design.');
  assert.equal(r.findings.length, 0);
});

test('redact keeps the local git identity and removes other addresses', () => {
  const r = redact('me@example.com and them@other.com', { selfEmail: 'me@example.com' });
  assert.ok(r.text.includes('me@example.com'));
  assert.ok(r.text.includes('<redacted:email>'));
  assert.equal(r.findings.find((f) => f.kind === 'email').count, 1);
});

test('redact fails closed on a non-string rather than passing it through', () => {
  assert.throws(() => redact(null), TypeError);
  assert.throws(() => redact({ body: 'x' }), TypeError);
});

test('redactNode scans both title and body', () => {
  const { node, findings } = redactNode({
    ...base,
    title: `key ${fake('AKIA', 16)}`,
    body: fake('ghp_', 36),
  });
  assert.ok(node.title.includes('<redacted:aws-access-key>'));
  assert.ok(node.body.includes('<redacted:github-token>'));
  assert.equal(findings.length, 2);
});

test('redactNode scans every string field, not just title and body', () => {
  const { node, findings } = redactNode({
    ...base,
    source: `manual ${fake('AKIA', 16)}`,
    repos: [`db.internal`],
    edges: [{ rel: 'depends-on', dst: fake('ghp_', 36) }],
  });
  assert.ok(node.source.includes('<redacted:aws-access-key>'));
  assert.ok(node.repos[0].includes('<redacted:internal-host>'));
  assert.ok(node.edges[0].dst.includes('<redacted:github-token>'));
  assert.equal(findings.length, 3);
});

test('a secret in an id aborts the write instead of reaching disk', () => {
  const { node } = redactNode({ ...base, id: fake('ghp_', 36) });
  assert.throws(() => validateNode(node));
});

// --- frontmatter and hashing --------------------------------------------------

test('serialize then parse round-trips a title containing a colon', () => {
  const node = validateNode({ ...base, title: 'Auth: sessions, not JWT' });
  const back = store.parseNote(store.serializeNote(node));
  assert.equal(back.title, 'Auth: sessions, not JWT');
});

test('edges round-trip, including the empty case', () => {
  const withEdges = validateNode({ ...base, edges: [{ rel: 'depends-on', dst: 'db' }] });
  assert.deepEqual(store.parseNote(store.serializeNote(withEdges)).edges, [
    { rel: 'depends-on', dst: 'db' },
  ]);
  const without = validateNode({ ...base });
  assert.deepEqual(store.parseNote(store.serializeNote(without)).edges, []);
});

test('parseNote rejects a file with no frontmatter', () => {
  assert.throws(() => store.parseNote('just a body'), /missing frontmatter/);
  assert.throws(() => store.parseNote('---\nid: x\nno terminator'), /unterminated frontmatter/);
});

test('parseNote strips a leading BOM, which Windows editors add', () => {
  // The BOM lands in front of the opening `---`, so leaving it in place fails the
  // frontmatter check and the whole note throws as malformed. Notes are edited by
  // hand on a Windows desktop, so this arrives through normal use rather than
  // through anything exotic.
  const serialized = store.serializeNote(validateNode({ ...base }));
  const parsed = store.parseNote(`\uFEFF${serialized}`);
  assert.equal(parsed.id, base.id);
  assert.equal(parsed.title, base.title);
});

test('a BOM inside the body is content and survives the round trip', () => {
  // Only a leading BOM is an encoding marker. One in the middle is a character the
  // note is about, and stripping it would quietly corrupt what was captured.
  const node = validateNode({ ...base, body: `mid\uFEFFbody` });
  assert.equal(store.parseNote(store.serializeNote(node)).body, `mid\uFEFFbody`);
});

test('toPromptFile strips a leading BOM before reading the description', () => {
  // splitFrontmatter treats a file that does not start with `---` as all body, so an
  // unstripped BOM does not throw here: the description silently degrades to the
  // generic fallback and every VS Code prompt file ships with the wrong one.
  const skill = '---\nname: recall\ndescription: "Durable project knowledge."\n---\n\nBody.\n';
  const out = toPromptFile(`\uFEFF${skill}`, { name: 'recall' });
  assert.match(out, /description: "Durable project knowledge\."/);
  assert.doesNotMatch(out, /agent-memory: recall/);
});

test('contentHash ignores whitespace, trailing spaces and line endings', () => {
  const a = store.contentHash({ type: 'system', title: 'T', body: 'one\ntwo' });
  const b = store.contentHash({ type: 'system', title: ' T ', body: 'one  \r\ntwo\n\n' });
  assert.equal(a, b);
});

test('contentHash separates notes that share a body but not a title', () => {
  // Hashing the body alone would silently merge two genuinely different notes.
  const a = store.contentHash({ type: 'system', title: 'Auth', body: 'same' });
  const b = store.contentHash({ type: 'system', title: 'Billing', body: 'same' });
  assert.notEqual(a, b);
});

test('normalizeTitle collapses punctuation and case', () => {
  assert.equal(store.normalizeTitle('Auth: sessions, not JWT!'), 'auth sessions not jwt');
  assert.equal(store.normalizeTitle('auth   sessions not jwt'), 'auth sessions not jwt');
});

// --- config -------------------------------------------------------------------

test('config falls back to defaults and rejects nonsense values', () => {
  saveConfig({ treeLines: 40 });
  assert.equal(loadConfig().treeLines, 40);
  saveConfig({ treeLines: -1, digestChars: 'lots' });
  assert.equal(loadConfig().treeLines, 40, 'a bad value must not overwrite a good one');
  assert.equal(loadConfig().digestChars, DEFAULTS.digestChars);
});

test('saveConfig deduplicates and sorts skill paths', () => {
  saveConfig({ skillPaths: ['/b/SKILL.md', '/a/SKILL.md', '/b/SKILL.md'] });
  assert.deepEqual(loadConfig().skillPaths, ['/a/SKILL.md', '/b/SKILL.md']);
});

// --- view ---------------------------------------------------------------------

const view = await import('../src/view.js');

/** A note shaped like one listNotes() returns. */
const vn = (id, type, edges = [], extra = {}) => ({
  id, type, title: `Title of ${id}`, body: `Body of ${id}`, repos: [], edges, archived: 0,
  path: `/fixture/${type}/${id}.md`, ...extra,
});

test('view model: files with no id are each reported broken, not merged into one node', () => {
  // protects=audits.broken for frontmatter that parses but has no id; fails_when=two such
  // files collapse onto one `undefined` key and one disappears, or a nameless node is
  // drawn; no_claim=what listNotes() does with such a file.
  const notes = [
    vn('real', 'system'),
    { ...vn(undefined, 'decision'), path: '/fixture/decision/x.md' },
    { ...vn('', 'decision'), path: '/fixture/decision/y.md' },
  ];
  const m = view.buildViewModel(notes);
  assert.deepEqual(m.nodes.map((n) => n.id), ['real']);
  assert.deepEqual(m.audits.broken.map((b) => b.path), ['/fixture/decision/x.md', '/fixture/decision/y.md']);
});

test('view staleness: a SHA with no repository is unchecked, never measured here', () => {
  // protects=makeStaleFn's provenance rule; fails_when=a repo-less capture is counted
  // against whatever checkout is open and reported stale or rewritten; no_claim=behaviour
  // outside a git checkout (covered by the integration test).
  const fn = view.makeStaleFn({ cfg: { staleAnnotateCommits: 10 } });
  assert.equal(fn({ id: 'g', captured_sha: 'deadbeef'.repeat(5), repos: [] }), 'unchecked');
  assert.equal(fn({ id: 'g2', captured_sha: 'deadbeef'.repeat(5) }), 'unchecked');
  assert.equal(fn({ id: 'n', repos: [] }), null, 'no SHA, nothing to measure');
});

test('view model: a note with no edges in or out is the one orphan', () => {
  // protects=audits.orphans; fails_when=a note reached only by an incoming edge, or one
  // whose only edge touches an archived note, is reported as an orphan; no_claim=that
  // the graph drawing places orphans anywhere in particular.
  const m = view.buildViewModel([
    vn('lone', 'convention'),
    vn('a', 'system', [{ rel: 'depends-on', dst: 'b' }]),
    vn('b', 'system'),
    vn('c', 'decision', [{ rel: 'applies-to', dst: 'old' }]),
    vn('old', 'decision', [], { archived: 1 }),
  ]);
  assert.deepEqual(m.audits.orphans, ['lone']);
  assert.equal(m.nodes.find((n) => n.id === 'b').degree, 1, 'incoming edges count');
});

test('view model: an edge to a missing id is dangling and does not count as a link', () => {
  // protects=audits.dangling and degree; fails_when=a dangling edge is missed, or makes
  // its source look connected; no_claim=how an edge into an unparseable note is shown
  // (its id is unreadable, so such an edge is dangling too).
  const m = view.buildViewModel([
    vn('src', 'decision', [{ rel: 'depends-on', dst: 'ghost' }, { rel: 'applies-to', dst: 'real' }]),
    vn('real', 'system'),
    vn('only-dangling', 'convention', [{ rel: 'depends-on', dst: 'ghost' }]),
  ]);
  assert.deepEqual(m.audits.dangling, [
    { src: 'only-dangling', rel: 'depends-on', dst: 'ghost' },
    { src: 'src', rel: 'depends-on', dst: 'ghost' },
  ]);
  assert.equal(m.nodes.find((n) => n.id === 'src').degree, 1, 'only the real edge counts');
  assert.deepEqual(m.audits.orphans, ['only-dangling'], 'a dangling edge alone is no connection');
});

test('view model: every contradicts edge is reported, and its ends are not orphans', () => {
  // protects=audits.contradictions; fails_when=a contradicts edge is dropped or its
  // direction swapped; no_claim=that the two notes really disagree.
  const m = view.buildViewModel([
    vn('x', 'system', [{ rel: 'contradicts', dst: 'y' }]),
    vn('y', 'system'),
  ]);
  assert.deepEqual(m.audits.contradictions, [{ a: 'x', b: 'y' }]);
  assert.deepEqual(m.audits.orphans, []);
});

test('view model: an unparseable note is listed as broken, never as a node', () => {
  // protects=audits.broken; fails_when=a parse failure is silently dropped or rendered
  // as an empty node; no_claim=anything about the wording of the parse error.
  const err = '/fixture/system/bad.md: missing frontmatter';
  const m = view.buildViewModel([
    vn('ok', 'system'),
    { __error: err, path: '/fixture/system/bad.md', id: 'bad', type: 'system', archived: 0 },
  ]);
  assert.deepEqual(m.audits.broken, [{ path: '/fixture/system/bad.md', error: err }]);
  assert.deepEqual(m.nodes.map((n) => n.id), ['ok']);
});

test('view model: archived notes are drawn but never audited as orphan or stale', () => {
  // protects=archived exclusion from orphans and stale; fails_when=an archived note
  // inflates an audit count or is dropped from nodes; no_claim=that the real staleFn
  // is correct (stubbed here; the git-backed path is tested in integration).
  const staleFn = (n) => (n.id === 'fresh' ? null : { status: 'stale', commits: 40 });
  const m = view.buildViewModel([
    vn('gone', 'system', [], { archived: 1, captured_sha: 'abc1234' }),
    vn('old-active', 'system', [{ rel: 'depends-on', dst: 'fresh' }], { captured_sha: 'abc1234' }),
    vn('fresh', 'system'),
  ], { staleFn });
  assert.equal(m.nodes.find((n) => n.id === 'gone').archived, 1);
  assert.deepEqual(m.audits.orphans, []);
  assert.deepEqual(m.audits.stale, ['old-active']);
  assert.equal(m.nodes.find((n) => n.id === 'gone').stale, null);
});

test('view html: a script-breaking note body stays inert text', () => {
  // protects=note content cannot script the page; fails_when=a body or title closes
  // the data script or lands an <img onerror> in markup; no_claim=browser-side
  // textContent use (inline script; covered by the manual checklist).
  const evil = `</script><img src=x onerror=alert(1)>${String.fromCharCode(0x2028)}`;
  const m = view.buildViewModel([vn('evil', 'system', [], { body: evil, title: evil })], { generated: 'T' });
  const html = view.renderHtml(m, view.layout(m));
  assert.equal(html.match(/<\/script>/gi).length, 2);
  assert.equal(html.match(/<script/gi).length, 2);
  assert.doesNotMatch(html, /<img src=x/i);
  const data = /<script type="application\/json" id="data">([^]*?)<\/script>/.exec(html)[1];
  assert.ok(!data.includes(String.fromCharCode(0x2028)), 'no raw line separator inside script');
  assert.equal(JSON.parse(data).nodes[0].body, evil, 'the body still round-trips intact');
});

test('view html: strict CSP and nothing loaded from anywhere', () => {
  // protects=the page is self-contained; fails_when=the template references external
  // script, styles, imports or URLs, or the CSP string drifts; no_claim=that a browser
  // honours a meta-tag CSP on a file:// page.
  const html = view.renderHtml(view.buildViewModel([], { generated: 'T' }), {});
  assert.ok(html.includes(
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">`,
  ));
  assert.doesNotMatch(html, /<script[^>]+src=/i);
  assert.doesNotMatch(html, /<link\b/i);
  assert.doesNotMatch(html, /@import/i);
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.match(
    html,
    /data-audit="orphans"[^>]*><span class="n">0<.*data-audit="dangling"[^>]*><span class="n">0<.*data-audit="contradictions"[^>]*><span class="n">0<.*data-audit="stale"[^>]*><span class="n">0<.*data-audit="broken"[^>]*><span class="n">0<.*data-audit="unchecked"[^>]*><span class="n">0</s,
    'zero counts are shown, in the fixed order',
  );
});

test('view layout: unlinked notes sit on a tidy shelf below the graph, not scattered through it', () => {
  // protects=a readable graph when many notes have no edges; fails_when=unlinked notes
  // are placed among the linked ones, overlap each other, or run off the canvas;
  // no_claim=the exact grid metrics.
  const notes = [vn('hub', 'system', [{ rel: 'depends-on', dst: 'leaf' }]), vn('leaf', 'decision')];
  for (let i = 0; i < 15; i++) notes.push(vn(`lonely-${String(i).padStart(2, '0')}`, 'convention'));
  const m = view.buildViewModel(notes, { engagement: 'default', generated: 'x' });
  const pos = view.layout(m, { width: 1200, height: 800 });
  const box = view.sceneBox(m, pos);
  for (const id of ['hub', 'leaf']) {
    assert.ok(pos[id].y < 800 && pos[id].x > 0 && pos[id].x < 1200, `${id} stays in the graph area`);
  }
  const graphBottom = Math.max(pos.hub.y, pos.leaf.y);
  const shelf = Object.keys(pos).filter((id) => id.startsWith('lonely-')).map((id) => pos[id]);
  assert.equal(shelf.length, 15);
  for (const p of shelf) {
    assert.ok(p.y > graphBottom + 20 && p.y < box.y + box.h, `shelf y ${p.y} is below the graph and inside the frame`);
    assert.ok(p.x > box.x && p.x + 180 <= box.x + box.w, `shelf x ${p.x} leaves a column for its label`);
  }
  let minD = Infinity;
  for (let i = 0; i < shelf.length; i++) {
    for (let j = i + 1; j < shelf.length; j++) {
      minD = Math.min(minD, Math.hypot(shelf[i].x - shelf[j].x, shelf[i].y - shelf[j].y));
    }
  }
  assert.ok(minD >= 30, `closest shelf pair ${minD.toFixed(1)}px apart`);
});

test('view layout: labels of linked notes never overprint each other', () => {
  // protects=the declutter pass; fails_when=two linked notes' label boxes (circle plus
  // the label drawn under it) intersect, which is the overlap the first release shipped
  // with; no_claim=labels clear every edge line.
  const leaves = Array.from({ length: 11 }, (_, i) => `a-rather-long-note-identifier-${i}`);
  const notes = [vn('hub', 'system', leaves.map((dst) => ({ rel: 'depends-on', dst })))];
  for (const id of leaves) notes.push(vn(id, 'decision', [{ rel: 'relates-to', dst: 'chain-end' }]));
  notes.push(vn('chain-end', 'convention'));
  const m = view.buildViewModel(notes, { engagement: 'default', generated: 'x' });
  const pos = view.layout(m, { width: 1200, height: 800 });
  const box = (n) => {
    const r = view.nodeRadius(n.degree);
    const w = Math.max(view.labelWidth(n.id), 2 * r);
    const p = pos[n.id];
    return { l: p.x - w / 2, r: p.x + w / 2, t: p.y - r, b: p.y + r + 20 };
  };
  const boxes = m.nodes.map((n) => [n.id, box(n)]);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [ia, a] = boxes[i];
      const [ib, b] = boxes[j];
      const overlap = a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
      assert.ok(!overlap, `${ia} and ${ib} overprint`);
    }
  }
  for (const [id, b] of boxes) {
    assert.ok(b.l >= 0 && b.r <= 1200 && b.t >= 0 && b.b <= 800, `${id} is inside the canvas`);
  }
});

test('view html: the same notes and timestamp give byte-identical output', () => {
  // protects=determinism of model, layout and html; fails_when=a clock, Math.random or
  // input order leaks into the bytes; no_claim=identical output across Node versions.
  const notes = () => [
    vn('b', 'decision', [{ rel: 'contradicts', dst: 'a' }]),
    vn('a', 'system', [{ rel: 'depends-on', dst: 'c' }]),
    vn('c', 'constraint'),
    vn('d', 'convention', [], { archived: 1 }),
  ];
  const render = (list) => {
    const m = view.buildViewModel(list, { engagement: 'default', generated: '2026-01-01T00:00:00.000Z' });
    return view.renderHtml(m, view.layout(m));
  };
  assert.equal(render(notes()), render(notes()));
  assert.equal(render(notes()), render(notes().reverse()), 'input order does not leak');
});

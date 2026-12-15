#!/usr/bin/env node
import { readFileSync, existsSync, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { execFileSync, execFile } from 'node:child_process';
import {
  loadConfig, saveConfig, paths, NOTE_TYPES, ENGAGEMENT, ENGAGEMENT_RE, ENGAGEMENT_POINTER,
  ENGAGEMENT_MARKER, DEFAULT_ENGAGEMENT, STORE_BASE, engagementRoot,
} from './config.js';
import { ensureStore, writeNote, normalizeTitle, listNotes } from './store.js';
import {
  openDb, reindex, searchNodes, getNodeRow, markAccessed, nodeCount, hasFts,
} from './index-db.js';
import { neighborhood, applyBudget } from './graph.js';
import {
  buildTree, renderTree, buildDigest, buildCaptureNudge, buildBrief, renderBrief,
} from './digest.js';
import { compact, maybeCompact } from './compact.js';
import { staleness, currentRepo, reviewCandidates, captureGap } from './staleness.js';
import { setup as runSetup, unlinkSkills, danglingSkillLinks, SKILLS } from './setup.js';
import { detectTargets, installableTargets } from './targets.js';
import { join, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWrite } from './atomic.js';
import { redactNodeForExport, buildReceipt, renderReceipt } from './pii.js';
import { redact } from './redact.js';
import { buildViewModel, layout, renderHtml, renderSummary, makeStaleFn } from './view.js';

/**
 * One process, one answer.
 *
 * Every command completes in a single invocation with no daemon and no server,
 * because a background process is the first thing a locked-down desktop refuses to
 * run and the first thing that breaks after a reboot.
 */

const MIN_NODE = [22, 16];

/**
 * Where this process is actually running from, and what version it is.
 *
 * "What am I running" is the first question in every install problem and used to need
 * `npm list -g` to answer, which reports what npm believes rather than what is on PATH.
 * These read the package next to the running code, so they answer for the copy that
 * will actually execute.
 */

/**
 * The id of a note that failed to write, as it may be printed. A refused note was never
 * redacted on disk because it never reached disk, but its id still goes to stdout, which
 * an agent reads into its context. So it is scanned like everything else.
 */
function shownId(id) {
  if (typeof id === 'string') return redact(id).text;
  // Anything else already failed validation. Coercing it could throw (an object whose
  // toString is not a function) and stop the batch, so it is reported as absent.
  return typeof id === 'number' || typeof id === 'boolean' ? String(id) : null;
}
function packageRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

function installedVersion() {
  try {
    return JSON.parse(readFileSync(join(packageRoot(), 'package.json'), 'utf8')).version;
  } catch {
    return 'unknown';
  }
}

/**
 * Whether the running code lives outside any `node_modules` tree.
 *
 * `npm install -g <folder>` links rather than copies, so a global install can be a
 * pointer at a checkout the user will eventually tidy away — and skill links, which
 * resolve relative to this file, follow it there. Node resolves symlinks before it sets
 * `import.meta.url`, so the link itself is already invisible from in here; what stays
 * visible, and is the thing that actually matters, is that the code is not sitting in an
 * installed package. Running from a working copy is legitimate, so this reports the
 * condition rather than failing on it.
 */
function runningFromWorkingCopy() {
  return !packageRoot().split(sep).includes('node_modules');
}

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      opts._.push(a);
      continue;
    }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      opts[key] = true;
    } else {
      opts[key] = next;
      i++;
    }
  }
  return opts;
}

function num(v, fallback) {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function nodeVersionOk() {
  const [maj, min] = process.versions.node.split('.').map((s) => Number.parseInt(s, 10));
  return maj > MIN_NODE[0] || (maj === MIN_NODE[0] && min >= MIN_NODE[1]);
}

function git(args, cwd = process.cwd()) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
  } catch {
    return null;
  }
}

const USAGE = `agent-memory — durable cross-repo knowledge for coding agents

  setup                                  link all three skills, build the store
                                         (run this once, by hand, after install)
  uninstall                              remove the skill links; keeps every note
  init [--skills "<p1>,<p2>"]            create the store; register skill files
  index                                  rebuild index.db from notes/
  tree [--repo <name>] [--all]           routing map, scoped to a repo
  get <id> [--depth N] [--budget N]      a note plus its neighborhood
           [--include-archived]
  search <terms> [--limit N]             full-text fallback when the tree misses
  write --from-json <file>               validated upsert; used by the skills
        [--source <name>] [--repo <name>]
  brief [--repo <name>]                  what is already known here, before capturing
  compact                                dedup, decay, reindex, regenerate
  doctor                                 preflight and health report
  export [--scope global|repo|all]       knowledge worth carrying to another machine
         [--out <file>]                  defaults to global scope only
  import <file> [--dry-run]              bring an export in, provenance intact
  engagement [show|list|use <name>]      which client store this window writes to
             [purge <name> --yes]        delete one engagement's store entirely
  view [--no-open] [--archived]          self-contained HTML graph + audits

  --version                              this version, and the path it runs from

Add --json to any command for machine-readable output.
Engagement: ${ENGAGEMENT.name} (${ENGAGEMENT.source})
Store: ${paths.root}`;

// --- commands ---------------------------------------------------------------

function cmdInit(opts) {
  ensureStore();

  // Registered before the compact below, so the very first run already writes the
  // digest into each skill description rather than leaving it as a placeholder.
  let registered = [];
  if (typeof opts.skills === 'string') {
    const existing = loadConfig().skillPaths || [];
    const incoming = opts.skills.split(',').map((s) => s.trim()).filter(Boolean);
    registered = [...new Set([...existing, ...incoming])];
    saveConfig({ skillPaths: registered });
  }

  const db = openDb();
  const result = compact({ db });
  db.close();
  return {
    ok: true,
    store: paths.root,
    notes: result.indexed,
    skills: registered,
    digest: result.digest,
    text: [
      `Store ready at ${paths.root}`,
      `${result.indexed} notes indexed.`,
      ...registered.map((s) => `registered skill ${s}`),
    ].join('\n'),
  };
}

/**
 * Link the skills into both agents and build the store.
 *
 * This is the only thing that writes into an agent's directory, and it only runs when
 * a person types it. The package deliberately ships no install hook: writing into
 * another tool's agent surface from an install script is the shape of a supply-chain
 * agent hijack, whoever does it and for whatever reason.
 */
function cmdSetup() {
  ensureStore();
  const r = runSetup({ compactFn: () => compact() });

  const lines = [];
  for (const t of r.targets) {
    lines.push(`  ${t.label}`);
    for (const s of r.installed.filter((i) => i.target === t.id)) {
      lines.push(`    [${s.mode}] ${s.path}`);
    }
  }

  // Detected but not written to. Saying so is the point: silence would read as
  // "supported" for a tool we deliberately skipped.
  const skipped = detectTargets().filter((t) => t.kind === 'unsupported');
  if (skipped.length) {
    lines.push('', '  Detected but not installable:');
    for (const t of skipped) lines.push(`    ${t.label} — ${t.note}`);
  }
  if (r.copies.length) {
    lines.push(
      '',
      '  Some skills were copied rather than linked, which happens on a network-backed',
      '  profile. Re-run `agent-memory setup` after upgrading to refresh them.',
    );
  }

  // Naming what did not install is the whole point. A run that silently installs
  // eleven of twelve reads as a success and sends the user back to an editor that is
  // still missing a skill.
  if (r.failed.length) {
    lines.push('', '  Failed:');
    for (const f of r.failed) lines.push(`    [failed] ${f.path} — ${f.error}`);
    lines.push(
      '',
      '  A path that will not clear is usually a leftover link from an install that has',
      '  since moved. `agent-memory uninstall` reclaims those, then run setup again.',
    );
  }
  if (r.compactError) {
    lines.push(
      '',
      `  Skills are installed, but refreshing the /recall and /remember descriptions failed: ${r.compactError}`,
      '  Run `agent-memory index` then `agent-memory compact` to retry just that step.',
    );
  }

  return {
    ok: true,
    ...r,
    text: [
      `Installed for ${r.targets.length} agent${r.targets.length === 1 ? '' : 's'}:`,
      ...lines,
      '',
      `Store ready at ${paths.root} (${r.notes} notes).`,
      'Restart your editor, then try /recall, /remember or /handoff.',
    ].join('\n'),
  };
}

/**
 * Remove the skill links, leaving every note in place.
 *
 * Runs from npm's preuninstall hook so that `npm uninstall -g` does not leave links
 * pointing into a deleted package. The store is deliberately untouched: it is plain
 * markdown, it is the user's own writing, and it stays readable with no tooling.
 */
function cmdUninstall() {
  const r = unlinkSkills();
  return {
    ok: true,
    ...r,
    store: paths.root,
    text: [
      ...r.removed.map((p) => `  [removed] ${p}`),
      ...r.kept.map((p) => `  [kept]    ${p} (not ours)`),
      r.removed.length ? '' : 'No skill links found.',
      `Your notes are untouched at ${paths.root}.`,
      'They are plain markdown and stay readable with nothing installed.',
    ].filter(Boolean).join('\n'),
  };
}

function cmdIndex() {
  const db = openDb({ reindexOnCreate: false });
  const r = reindex(db);
  db.close();
  const warnings = [
    ...r.malformed.map((m) => `unparseable: ${m.path} (${m.error})`),
    ...r.duplicates.map((d) => `duplicate id ${d.id}: kept ${d.kept}, ignored ${d.dropped}`),
  ];
  return {
    ok: r.malformed.length === 0,
    indexed: r.indexed,
    warnings,
    text: [`${r.indexed} notes indexed.`, ...warnings].join('\n'),
  };
}

function cmdTree(opts) {
  const cfg = loadConfig();
  const db = openDb();
  const repo = opts.repo === true ? null : (opts.repo ?? currentRepo());
  const result = buildTree(db, { repo, all: !!opts.all, cfg });
  // Only when scoped to a repo. Across all repos there is no single history to
  // measure against, and a number that means nothing is worse than no number.
  const gap = repo ? captureGap(db, { cfg, repo }) : null;
  db.close();
  return { ok: true, ...result, gap, text: renderTree({ ...result, gap }) };
}

/**
 * Tier 2 of the capture pipeline: what the store already knows, before writing to it.
 *
 * The counterpart to \`tree\`. Same scoping, same budget, opposite reader: \`tree\` tells an
 * agent which note answers a question, this tells it which note it is about to write
 * twice. One call, in a turn already paid for.
 */
function cmdBrief(opts) {
  const cfg = loadConfig();
  const db = openDb();
  // \`--repo\` with no value means every repo, matching tree. Anything else names one.
  const repo = opts.repo === true ? null : (opts.repo ?? currentRepo());
  const result = buildBrief(db, { repo, cfg });
  db.close();
  return { ok: true, ...result, text: renderBrief(result) };
}

function cmdGet(opts) {
  const cfg = loadConfig();
  const id = opts._[0];
  if (!id) return { ok: false, error: 'get requires a node id', text: 'get requires a node id' };

  const db = openDb();
  const includeArchived = !!opts['include-archived'];
  // Looked up permissively so that an archived node can be reported as archived.
  // Without this the traversal below would silently prune the root and return an
  // empty result that reads exactly like "this note does not exist".
  const root = getNodeRow(db, id, { includeArchived: true });
  if (root?.archived && !includeArchived) {
    db.close();
    return {
      ok: false,
      error: `${id} is archived`,
      archived: true,
      text: `${id} is archived (superseded, merged, or decayed).\nRetrieve it with: agent-memory get ${id} --include-archived`,
    };
  }
  if (!root) {
    // A miss is a routing failure, not a dead end. Offer what search would find.
    const near = searchNodes(db, id, { limit: 5 }).map((n) => ({ id: n.id, title: n.title }));
    db.close();
    return {
      ok: false,
      error: `no note with id ${id}`,
      suggestions: near,
      text: [`No note with id ${id}.`, ...near.map((n) => `  did you mean ${n.id} — ${n.title}`)].join('\n'),
    };
  }

  const depth = num(opts.depth, 1);
  const budget = num(opts.budget, cfg.getBudgetBytes);
  const hood = neighborhood(db, id, { depth, includeArchived });
  const { kept, omitted, overBudget, bytes } = applyBudget(hood, budget);

  markAccessed(db, kept.map((n) => n.id));
  const cwd = process.cwd();
  const repo = currentRepo(cwd);
  const nodes = kept.map((n) => ({ ...n, stale: staleness(n, { cwd, cfg, repo }) }));
  db.close();

  const lines = [];
  for (const n of nodes) {
    const note = n.stale ? `  [${n.stale.note}]` : '';
    lines.push(`## ${n.id}  [${n.type}]  depth ${n.depth}${note}`);
    lines.push(n.title);
    lines.push('');
    lines.push(n.body);
    if (n.edges.length) lines.push('', ...n.edges.map((e) => `  -> ${e.rel} ${e.dst}`));
    lines.push('');
  }
  if (omitted.length) {
    lines.push(`${omitted.length} nodes omitted for budget: ${omitted.map((o) => o.id).join(', ')}`);
    lines.push('Ask for one by id with: agent-memory get <id>');
  }
  if (overBudget) {
    lines.push(
      `Note: ${bytes} bytes returned, over the ${budget} budget, because constraints are never dropped.`,
    );
  }
  return { ok: true, root: id, depth, bytes, nodes, omitted, overBudget, text: lines.join('\n') };
}

function cmdSearch(opts) {
  const terms = opts._.join(' ');
  const db = openDb();
  const hits = searchNodes(db, terms, {
    limit: num(opts.limit, 10),
    includeArchived: !!opts['include-archived'],
  });
  db.close();
  return {
    ok: true,
    query: terms,
    hits: hits.map((n) => ({ id: n.id, type: n.type, title: n.title })),
    text: hits.length
      ? hits.map((n) => `${n.type.padEnd(10)} ${n.id}  ${n.title}`).join('\n')
      : `No match for ${JSON.stringify(terms)}.`,
  };
}

function readNodesFrom(file) {
  // `-` means stdin. Naming a temp file takes a shell variable, and some agent
  // terminals rewrite `$`-prefixed lines before the shell ever sees them, which
  // corrupts the payload into malformed JSON with nothing to point at. Reading the
  // document straight off the pipe removes the variable, and with it the failure.
  const raw = JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf8'));
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.nodes)) return raw.nodes;
  return [raw];
}

/**
 * A readable slice of a note body, cut on a boundary rather than mid-word.
 *
 * Enough to decide whether two notes make the same claim, and no more: this rides
 * inside a `write` response, which is not the place to reproduce a 4 KB note.
 */
function clip(body, limit) {
  const text = String(body ?? '').trim();
  if (text.length <= limit) return { text, truncated: false };
  const head = text.slice(0, limit);
  const cut = Math.max(head.lastIndexOf('\n'), head.lastIndexOf(' '));
  return { text: (cut > limit / 2 ? head.slice(0, cut) : head).trimEnd(), truncated: true };
}

function cmdWrite(opts) {
  const file = opts['from-json'];
  if (!file || file === true || (file !== '-' && !existsSync(file))) {
    return {
      ok: false,
      error: 'write requires --from-json <file>, or - to read stdin',
      text: 'write requires --from-json <file>, or - to read stdin',
    };
  }

  const cfg = loadConfig();
  const cwd = process.cwd();
  const repo = opts.repo === true ? currentRepo(cwd) : (opts.repo ?? currentRepo(cwd));
  const sha = git(['rev-parse', 'HEAD'], cwd);
  const selfEmail = git(['config', 'user.email'], cwd) || '';

  let incoming;
  try {
    incoming = readNodesFrom(file);
  } catch (err) {
    return {
      ok: false,
      error: `unreadable JSON: ${err.message}`,
      text: `Unreadable JSON: ${err.message}`,
    };
  }

  const db = openDb();
  const before = nodeCount(db, { includeArchived: true });

  // Normalized titles of what already exists, so two agents naming one thing two
  // different ways surface as a collision instead of quietly becoming two nodes.
  // Bodies are deliberately not loaded here: a collision is rare, and paying for every
  // body in the store to describe the one that collided is the wrong trade.
  const titles = new Map();
  for (const row of db.prepare('SELECT id, title, content_hash FROM nodes').all()) {
    titles.set(normalizeTitle(row.title), { id: row.id, hash: row.content_hash });
  }

  const written = [];
  const failed = [];
  const warnings = [];
  const collisions = [];
  for (const raw of incoming) {
    const node = { ...raw };
    node.source = node.source || (opts.source === true ? undefined : opts.source) || 'manual';
    if (repo && !node.repos?.length && node.scope !== 'global') node.repos = [repo];
    // A commit sha only means something for a note about this repository.
    if (!node.captured_sha && sha && repo && (node.repos || []).includes(repo)) {
      node.captured_sha = sha;
    }

    const collision = titles.get(normalizeTitle(node.title));
    try {
      const res = writeNote(node, { selfEmail });
      if (collision && collision.id !== res.node.id) {
        // The id alone forced a second turn: deciding whether this is a duplicate to
        // merge or a genuine contradiction needs the other note's words, and fetching
        // them meant another `get`, which on a per-prompt biller is another request.
        // One row, and only when a collision actually happened.
        const other = getNodeRow(db, collision.id);
        const excerpt = other ? clip(other.body, cfg.collisionBodyChars) : null;
        collisions.push({
          id: res.node.id,
          existing: collision.id,
          existingType: other?.type ?? null,
          existingTitle: other?.title ?? null,
          existingArchived: Boolean(other?.archived),
          excerpt: excerpt?.text ?? null,
          truncated: Boolean(excerpt?.truncated),
        });
        warnings.push(
          `title collision: ${res.node.id} reads the same as existing ${collision.id}` +
            (other ? ` [${other.type}] ${other.title}` : '') +
            (other?.archived ? ' (archived)' : ''),
        );
      }
      written.push({
        id: res.node.id,
        type: res.node.type,
        created: res.created,
        redacted: res.findings,
      });
      if (res.findings.length) {
        warnings.push(
          `${res.node.id}: redacted ${res.findings.map((f) => `${f.count}x ${f.kind}`).join(', ')}`,
        );
      }
    } catch (err) {
      failed.push({ id: shownId(raw?.id), errors: err.errors ?? [err.message] });
    }
  }

  reindex(db);
  const after = nodeCount(db, { includeArchived: true });
  const compacted = maybeCompact(db, before, after, cfg);
  db.close();

  // Printed under the warning and indented, so it reads as evidence rather than as a
  // second instruction competing with the first.
  const collisionLines = collisions.flatMap((c) => [
    ...(c.excerpt ? c.excerpt.split('\n').map((l) => `    ${l}`) : []),
    ...(c.truncated ? [`    ... agent-memory get ${c.existing} for the rest`] : []),
    `    -> update ${c.existing} by id, or set supersedes or contradicts on ${c.id}.`,
  ]);

  const text = [
    ...written.map((w) => `${w.created ? 'created' : 'updated'} ${w.id} [${w.type}]`),
    ...warnings.map((w) => `warning: ${w}`),
    ...collisionLines,
    ...failed.map((f) => `failed ${f.id ?? '<no id>'}: ${f.errors.join('; ')}`),
    written.length ? '' : 'No nodes written.',
    compacted ? `compacted: ${compacted.indexed} notes indexed` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    ok: failed.length === 0, written, failed, warnings, collisions, compacted: !!compacted, text,
  };
}

function cmdCompact() {
  const r = compact();
  const text = [
    `${r.indexed} notes indexed.`,
    ...r.merged.map((m) => `merged ${m.id} into ${m.into}`),
    ...r.superseded.map((s) => `archived ${s.id}, superseded by ${s.by}`),
    ...r.decayed.map((d) => `archived ${d.id}, last seen ${d.lastSeen}`),
    ...r.malformed.map((m) => `warning: unparseable ${m.path}`),
    `digest ${r.digestChars} chars`,
    `capture nudge ${r.nudgeChars} chars`,
    ...r.skills.map((s) => `updated description in ${s}`),
    ...(r.skipped || []).map(
      (s) => `skipped ${s}: inside this package's git checkout, so the file is tracked`
    ),
  ].join('\n');
  return { ok: true, ...r, text };
}

function cmdDoctor() {
  const cfg = loadConfig();
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  // First, because everything below it is a fact about one engagement's store and
  // reading it against the wrong client is the mistake this is here to prevent.
  add('engagement', true, `${ENGAGEMENT.name} (${ENGAGEMENT.source})`);

  // Second, because "which version is this" preceded every other question in the one
  // install failure this tool has actually been debugged through, and answering it
  // needed a separate npm command that reports what npm believes rather than what ran.
  add('version', true, `${installedVersion()} at ${packageRoot()}`);

  // Skill links point at whatever copy of the code creates them. When that copy is a
  // working directory rather than an installed package, deleting the directory dangles
  // every link at once — which is exactly how this tool's own skill links were lost.
  // Reported, not failed: running from a checkout is a normal thing to do deliberately.
  add(
    'runs from an installed package',
    true,
    runningFromWorkingCopy()
      ? `no — working copy at ${packageRoot()}; skill links will point here, so moving or ` +
        'deleting it breaks them. For a durable install: `npm pack` then ' +
        '`npm install -g <tgz>`, and re-run setup.'
      : 'yes',
  );

  add('node version', nodeVersionOk(), `${process.versions.node} (need >= ${MIN_NODE.join('.')})`);
  if (!nodeVersionOk()) {
    return {
      ok: false,
      checks,
      text:
        `FAIL node version: ${process.versions.node}, need >= ${MIN_NODE.join('.')}.\n` +
        'node:sqlite carries FTS5 in Node core from 22.16 onward; there is no dependency to install.',
    };
  }

  ensureStore();
  add('store path', existsSync(paths.root), paths.root);

  const db = openDb();
  const integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check;
  add('index integrity', integrity === 'ok', String(integrity));
  add('fts5', hasFts(), hasFts() ? 'available' : 'unavailable, search falls back to LIKE');

  const notes = listNotes();
  const malformed = notes.filter((n) => n.__error);
  add(
    'notes parse',
    malformed.length === 0,
    malformed.length ? malformed.map((m) => m.path).join(', ') : `${notes.length} notes`,
  );

  const active = nodeCount(db);
  const counts = NOTE_TYPES.map(
    (t) => `${t} ${db.prepare('SELECT COUNT(*) AS c FROM nodes WHERE archived = 0 AND type = ?').get(t).c}`,
  ).join(', ');
  add('active notes', true, `${active} (${counts})`);

  const digest = buildDigest(db, { cfg });
  add('digest within cap', digest.length <= cfg.digestChars, `${digest.length}/${cfg.digestChars} chars`);

  // The nudge shares the cap and the silent fallback: over it, Tier 1 quietly becomes
  // the generic string, which reads exactly like a store with nothing to report.
  const nudge = buildCaptureNudge(db, { cfg });
  add('capture nudge within cap', nudge.length <= cfg.digestChars, `${nudge.length}/${cfg.digestChars} chars`);

  const registered = cfg.skillPaths || [];
  const missing = registered.filter((p) => !existsSync(p));
  add(
    'skills linked',
    registered.length > 0 && missing.length === 0,
    // Name what is broken. Listing the paths that resolve while reporting a failure
    // sends the reader to look at the one file that is fine.
    registered.length === 0
      ? 'none registered; run `agent-memory setup`'
      : missing.length
        ? `${missing.join(', ')} no longer exists — run \`agent-memory setup\``
        : registered.join(', '),
  );

  // Which agents are actually on this machine, so a user who installed and saw
  // nothing can tell "we did not find your editor" from "your editor ignored us".
  // Only what was found: listing every probed target reads as "all of these are here".
  const agents = detectTargets().filter((t) => t.detected);
  add(
    'agents detected',
    agents.some((t) => t.kind !== 'unsupported'),
    agents.map((t) => `${t.label}${t.kind === 'unsupported' ? ' (skipped)' : ''}`).join('; '),
  );

  // Detection is not installation, and conflating them is how this tool reports
  // healthy while doing nothing. Installing the package does not install the skills;
  // only `agent-memory setup` does, so the CLI routinely lands on PATH with every
  // agent directory empty while every other check here still passes. Verify the
  // files, per agent, rather than trusting that setup ever ran.
  const gaps = [];
  for (const t of installableTargets()) {
    const absent = SKILLS.filter((name) =>
      t.kind === 'skill-dir'
        ? !existsSync(join(t.dir, name, 'SKILL.md'))
        : !existsSync(join(t.dir, `${name}.prompt.md`)),
    );
    if (absent.length) gaps.push(`${t.label}: ${absent.join(', ')}`);
  }
  add(
    'skills installed',
    gaps.length === 0,
    gaps.length
      ? `${gaps.join('; ')} — run \`agent-memory setup\``
      : `${SKILLS.length} in each of ${installableTargets().length} agents`,
  );

  const dangling = danglingSkillLinks();
  add(
    'no broken skill links',
    dangling.length === 0,
    dangling.length
      ? `${dangling.join(', ')} — leftovers from an uninstall; remove them or run \`agent-memory setup\``
      : 'none',
  );

  const stale = reviewCandidates(db, { cfg });
  add(
    'staleness',
    stale.length === 0,
    stale.length ? `${stale.length} notes worth reviewing` : 'nothing far behind HEAD',
  );

  // The opposite failure to staleness, and the one that leaves no trace: a repo where
  // nothing was ever captured has no stale notes either, so it passes every check
  // above while knowing nothing at all.
  const gap = captureGap(db, { cfg });
  add(
    'capture gap',
    !gap?.note,
    gap?.note
      ?? (!gap
        ? 'not in a repository'
        : gap.notes === 0
          ? `nothing captured for ${gap.repo} yet, and not enough history for that to mean anything`
          : `${gap.notes} notes, nearest capture is current`),
  );
  db.close();

  const text = [
    ...checks.map((c) => `${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`),
    ...stale.map(
      (s) => `     review ${s.id} — ${s.reason}${s.commits === null ? '' : ` (${s.commits} commits)`}`,
    ),
  ].join('\n');

  // Staleness is a report, not a failure. Being told about it is the whole feature.
  const advisory = new Set(['staleness', 'capture gap', 'skills linked']);
  const fatal = checks.filter((c) => !c.ok && !advisory.has(c.name));
  return { ok: fatal.length === 0, checks, stale, gap, digest, nudge, text };
}

// --- dispatch ---------------------------------------------------------------

const EXPORT_SCOPES = ['global', 'repo', 'all'];

/**
 * Take the knowledge that is yours to take.
 *
 * Client work tends to live in its own environment, and when the engagement ends the
 * environment goes with it. What should survive is what was never the client's: your
 * conventions, the constraints an org imposes, the way you have learned to work.
 * What must not survive is their architecture.
 *
 * So this defaults to global scope and nothing else. Exporting a client's notes is
 * possible, because sometimes it is legitimately yours to move, but it takes saying
 * so out loud rather than forgetting a flag.
 *
 * `captured_sha` is deliberately dropped. It names a commit that does not exist
 * anywhere else, and a staleness signal that cannot be checked is worse than none:
 * it would either read as current forever or claim the history was rewritten.
 *
 * Personal identifiers are removed on the way out, and the export carries a receipt
 * saying which rule set ran and what it took. Scope decides whose knowledge travels;
 * the receipt decides whether it can be handed to a person.
 */
function cmdExport(opts) {
  const scope = opts.scope === true ? 'global' : (opts.scope ?? 'global');
  if (!EXPORT_SCOPES.includes(scope)) {
    return {
      ok: false,
      error: `scope must be one of ${EXPORT_SCOPES.join('|')}`,
      text: `--scope must be one of ${EXPORT_SCOPES.join(', ')}. Default is global.`,
    };
  }

  const all = listNotes().filter((n) => !n.__error && n.id);
  const active = opts['include-archived'] ? all : all.filter((n) => !n.archived);
  const picked = active.filter((n) => {
    const s = n.scope || (n.repos?.length ? 'repo' : 'global');
    return scope === 'all' || s === scope;
  });

  const nodes = picked.map((n) => ({
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    scope: n.scope || (n.repos?.length ? 'repo' : 'global'),
    repos: n.repos ?? [],
    confidence: n.confidence ?? 'observed',
    supersedes: n.supersedes ?? null,
    edges: n.edges ?? [],
    source: n.source ?? 'manual',
  }));

  // Export is the only path by which the store leaves this machine, which makes it
  // the only place disclosure control belongs. It is a different question from the
  // one capture-time redaction answers, and src/pii.js says why at length.
  const results = nodes.map((n) => ({ id: n.id, ...redactNodeForExport(n) }));
  const clean = results.filter((r) => !r.withheld).map((r) => r.node);
  const receipt = buildReceipt(results, { scanned: nodes.length });
  const payload = `${JSON.stringify({ nodes: clean, redaction: receipt }, null, 2)}\n`;

  if (typeof opts.out === 'string') {
    atomicWrite(opts.out, payload);
    return {
      ok: true,
      exported: clean.length,
      withheld: receipt.withheld.length,
      scope,
      out: opts.out,
      redaction: receipt,
      text: [
        `Exported ${clean.length} ${scope}-scope note${clean.length === 1 ? '' : 's'} to ${opts.out}.`,
        ...renderReceipt(receipt),
      ].join('\n'),
    };
  }
  // Straight to stdout so it pipes, with the count and the receipt on stderr where
  // they will not corrupt the document.
  process.stderr.write(`${clean.length} ${scope}-scope notes\n`);
  for (const line of renderReceipt(receipt)) process.stderr.write(`${line}\n`);
  return {
    ok: true,
    exported: clean.length,
    withheld: receipt.withheld.length,
    scope,
    nodes: clean,
    redaction: receipt,
    text: payload.trimEnd(),
  };
}

/**
 * Bring exported knowledge into this environment.
 *
 * Separate from `write` because `write` stamps the current repository and commit onto
 * whatever it is given, which is right for capture and wrong for this: it would
 * relabel another environment's knowledge as having been observed here.
 */
function cmdImport(opts) {
  const file = opts._[0] ?? opts.from;
  if (!file || file === true || (file !== '-' && !existsSync(file))) {
    return {
      ok: false,
      error: 'import requires a file, or - to read stdin',
      text: 'Usage: agent-memory import <file>   (or - to read stdin)',
    };
  }

  let incoming;
  try {
    incoming = readNodesFrom(file);
  } catch (err) {
    return { ok: false, error: `unreadable JSON: ${err.message}`, text: `Unreadable JSON: ${err.message}` };
  }

  const db = openDb();
  const existing = new Set(db.prepare('SELECT id FROM nodes').all().map((r) => r.id));

  if (opts['dry-run']) {
    db.close();
    const lines = incoming.map(
      (n) => `${existing.has(n.id) ? 'would update' : 'would create'} ${n.id} [${n.type}]`,
    );
    return {
      ok: true,
      dryRun: true,
      count: incoming.length,
      text: [...lines, '', 'Nothing written. Re-run without --dry-run to apply.'].join('\n'),
    };
  }

  const written = [];
  const failed = [];
  const warnings = [];
  for (const raw of incoming) {
    // Nothing from this environment is stamped on: no repo, no commit. An imported
    // note claims only what it claimed where it was written.
    // Stamped `import`, not the source it carried. How it was captured describes an
    // environment that no longer exists; here, the honest answer to where this came
    // from is that someone brought it in, and an audit should be able to see which.
    const node = { ...raw, source: 'import' };
    delete node.captured_sha;
    try {
      const res = writeNote(node);
      written.push({ id: res.node.id, type: res.node.type, created: res.created });
      if (res.findings.length) {
        warnings.push(
          `${res.node.id}: redacted ${res.findings.map((f) => `${f.count}x ${f.kind}`).join(', ')}`,
        );
      }
    } catch (err) {
      failed.push({ id: shownId(raw?.id), errors: err.errors ?? [err.message] });
    }
  }

  reindex(db);
  db.close();

  return {
    ok: failed.length === 0,
    imported: written.length,
    failed,
    warnings,
    text: [
      ...written.map((w) => `${w.created ? 'created' : 'updated'} ${w.id} [${w.type}]`),
      ...warnings.map((w) => `warning: ${w}`),
      ...failed.map((f) => `failed ${f.id}: ${f.errors.join('; ')}`),
    ].join('\n'),
  };
}

/**
 * Show, switch and purge engagements.
 *
 * Each engagement is a whole store on disk, so switching is a path change and
 * purging is a directory removal. Nothing here filters anything: the isolation is
 * structural, and a subcommand that got it wrong could not leak across the boundary
 * even if it tried.
 */
function cmdEngagement(opts) {
  const sub = opts._[0] ?? 'show';

  if (sub === 'show') {
    return {
      ok: true,
      engagement: ENGAGEMENT.name,
      source: ENGAGEMENT.source,
      store: paths.root,
      text: [
        `engagement: ${ENGAGEMENT.name}`,
        `decided by: ${ENGAGEMENT.source}`,
        `store:      ${paths.root}`,
      ].join('\n'),
    };
  }

  if (sub === 'list') {
    const found = listEngagements();
    return {
      ok: true,
      engagements: found,
      text: found
        .map((e) => `${e.name === ENGAGEMENT.name ? '*' : ' '} ${e.name.padEnd(24)} ${e.notes} notes`)
        .join('\n'),
    };
  }

  if (sub === 'use') {
    const name = opts._[1];
    if (!name || !ENGAGEMENT_RE.test(name)) return badEngagementName(name);
    mkdirSync(STORE_BASE, { recursive: true });
    atomicWrite(ENGAGEMENT_POINTER, `${name}\n`);
    return {
      ok: true,
      engagement: name,
      store: engagementRoot(name),
      text: [
        `engagement: ${name}`,
        `store:      ${engagementRoot(name)}`,
        '',
        'This is the fallback for every window on this machine. To pin one client tree',
        `instead, put the name in a ${ENGAGEMENT_MARKER} file at the top of it.`,
      ].join('\n'),
    };
  }

  if (sub === 'purge') {
    const name = opts._[1];
    if (!name || !ENGAGEMENT_RE.test(name)) return badEngagementName(name);
    if (name === DEFAULT_ENGAGEMENT) {
      return {
        ok: false,
        error: 'the default engagement cannot be purged',
        text: 'The default engagement cannot be purged. Delete individual notes instead.',
      };
    }
    const dir = engagementRoot(name);
    if (!existsSync(dir)) {
      return { ok: false, error: `no engagement named ${name}`, text: `No engagement named ${name}.` };
    }
    const notes = countNotes(dir);
    if (!opts.yes) {
      // Deleting a client's captured knowledge is not something to do because a name
      // was typed. Say exactly what goes, and make the caller ask again.
      return {
        ok: false,
        error: 'purge requires --yes',
        engagement: name,
        notes,
        text: [
          `This deletes ${notes} note${notes === 1 ? '' : 's'} and the whole store at:`,
          `  ${dir}`,
          '',
          'Nothing else is touched, and this cannot be undone. To go ahead:',
          `  agent-memory engagement purge ${name} --yes`,
        ].join('\n'),
      };
    }
    rmSync(dir, { recursive: true, force: true });
    return {
      ok: true,
      engagement: name,
      notes,
      removed: dir,
      // Stated as a fact someone can check, because "we deleted it" is a claim that
      // eventually has to be evidenced rather than asserted.
      text: [
        `Purged engagement ${name}: ${notes} note${notes === 1 ? '' : 's'} removed.`,
        `${dir} no longer exists.`,
        '',
        // Said every time, because the gap between "the store is gone" and "their
        // knowledge is gone" is exactly the assumption someone would make here.
        'Handoff files are not part of an engagement store and were not touched.',
        `Review ${join(dirname(STORE_BASE), 'handoffs')} yourself.`,
      ].join('\n'),
    };
  }

  return {
    ok: false,
    error: `unknown subcommand ${sub}`,
    text: 'Usage: agent-memory engagement [show|list|use <name>|purge <name> --yes]',
  };
}

function badEngagementName(name) {
  return {
    ok: false,
    error: 'invalid engagement name',
    text: [
      name ? `"${name}" is not a usable engagement name.` : 'An engagement name is required.',
      'Names become directory names: lower case, digits and hyphens, up to 64 characters.',
    ].join('\n'),
  };
}

/** Markdown files under a store, counted without opening its index. */
function countNotes(root) {
  const dir = join(root, 'notes');
  if (!existsSync(dir)) return 0;
  let n = 0;
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(d, entry.name));
      else if (entry.name.endsWith('.md')) n += 1;
    }
  };
  walk(dir);
  return n;
}

function listEngagements() {
  const out = [{ name: DEFAULT_ENGAGEMENT, notes: countNotes(engagementRoot(DEFAULT_ENGAGEMENT)) }];
  const dir = join(STORE_BASE, 'engagements');
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) out.push({ name: entry.name, notes: countNotes(join(dir, entry.name)) });
    }
  }
  // The active one may not exist on disk yet, and omitting it would read as absent.
  if (!out.some((e) => e.name === ENGAGEMENT.name)) out.push({ name: ENGAGEMENT.name, notes: 0 });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Write the store as one self-contained HTML page and open it.
 *
 * Read-only by construction: it reads markdown through listNotes() and never opens
 * the index, so it cannot create index.db, stamp `accessed`, or trigger a compact.
 * Looking at the graph must not change what decay later decides about it.
 */
function cmdView(opts) {
  ensureStore();
  const notes = listNotes();
  const cfg = loadConfig();
  const model = buildViewModel(notes, {
    staleFn: makeStaleFn({ cfg }),
    engagement: ENGAGEMENT.name,
    generated: new Date().toISOString(),
  });
  const html = renderHtml(model, layout(model), { showArchived: !!opts.archived });
  // Owner-only: the page carries every note body, and a store whose notes/ was locked
  // down should not leak them through a world-readable snapshot beside it.
  atomicWrite(paths.view, html, { mode: 0o600 });
  const summary = renderSummary(model);

  if (!opts['no-open']) openInBrowser(paths.view);

  const counts = Object.fromEntries(
    Object.entries(model.audits).map(([k, v]) => [k, typeof v === 'number' ? v : v.length]),
  );
  return { ok: true, path: paths.view, audits: counts, text: `view: ${paths.view}\n${summary}` };
}

/** Hand a file to the desktop's default handler. No shell; failure is not fatal. */
function openInBrowser(file) {
  let cmd;
  let args;
  let extra = {};
  if (process.platform === 'darwin') {
    cmd = 'open';
    args = [file];
  } else if (process.platform === 'win32') {
    // `start` is a cmd builtin. Its first quoted argument is a window title, hence the
    // empty one; verbatim arguments keep Node from re-escaping those quotes.
    cmd = 'cmd';
    args = ['/c', 'start', '""', `"${file}"`];
    extra = { windowsVerbatimArguments: true };
  } else {
    cmd = 'xdg-open';
    args = [file];
  }
  // stderr, not stdout: `view --json` prints a JSON result on stdout, and a trailing
  // plain-text line there would make a successful run unparseable.
  const fail = () => process.stderr.write('could not open a browser; open the file above by hand\n');
  try {
    execFile(cmd, args, { ...extra, timeout: 15000 }, (err) => { if (err) fail(); });
  } catch {
    fail();
  }
}

const COMMANDS = {
  setup: cmdSetup,
  uninstall: cmdUninstall,
  init: cmdInit,
  index: cmdIndex,
  tree: cmdTree,
  brief: cmdBrief,
  get: cmdGet,
  search: cmdSearch,
  write: cmdWrite,
  compact: cmdCompact,
  doctor: cmdDoctor,
  engagement: cmdEngagement,
  export: cmdExport,
  import: cmdImport,
  view: cmdView,
};

function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
    // Prints the path as well as the number. A version alone cannot tell you that the
    // binary on PATH belongs to a different install than the one you just upgraded.
    process.stdout.write(`${installedVersion()}\n${packageRoot()}\n`);
    return 0;
  }
  const fn = COMMANDS[cmd];
  if (!fn) {
    process.stderr.write(`Unknown command ${JSON.stringify(cmd)}.\n\n${USAGE}\n`);
    return 2;
  }
  // doctor is exempt: reporting the wrong Node version is precisely its job.
  if (cmd !== 'doctor' && !nodeVersionOk()) {
    process.stderr.write(
      `Node ${process.versions.node} is too old; agent-memory needs >= ${MIN_NODE.join('.')} for node:sqlite.\n`,
    );
    return 1;
  }

  const opts = parseArgs(rest);
  let result;
  try {
    result = fn(opts);
  } catch (err) {
    // err.message on its own loses the syscall and the path, which is the whole
    // difference between "Path is a directory" and knowing which path and which
    // operation. A user hitting this on a machine you cannot log into should be able
    // to paste one line and have it be enough; a stack is one env var further.
    const detail = [err.code, err.syscall, err.path].filter(Boolean).join(' ');
    const line = detail ? `Error: ${err.message} [${detail}]` : `Error: ${err.message}`;
    result = {
      ok: false,
      error: err.message,
      code: err.code ?? null,
      syscall: err.syscall ?? null,
      path: err.path ?? null,
      text: process.env.AGENT_MEMORY_DEBUG ? `${line}\n${err.stack}` : line,
    };
  }

  if (opts.json) {
    const { text: _text, ...payload } = result;
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    const out = result.text ?? JSON.stringify(result, null, 2);
    (result.ok === false ? process.stderr : process.stdout).write(`${out}\n`);
  }
  return result.ok === false ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));

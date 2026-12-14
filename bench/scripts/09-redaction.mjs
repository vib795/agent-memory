// Measurement 9: capture-time redaction of the 14 documented secret classes.
// One note per class (value in the body; for 4 classes also in the title), written through
// `write --from-json` from inside a synthetic git repo. Then every file under the store
// (notes/*.md, index.db and any -wal/-shm, ROUTING.md, view.html, an export) is byte-searched
// for each raw value, plus the CLI's TMPDIR. All values are obviously fake.
// Extra probes (reported separately): values in fields that are NOT title/body
// (`source`, `repos`, `id`, an edge `dst`), an RFC 5737 documentation IP, and a third-party email.
// For each probe the summary states plainly whether the raw value reached disk, and how the
// write ended (redacted / refused / written unredacted).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { am } from './lib.mjs';
import { redact } from '../../src/redact.js';
import { OUT as RAW, REPOS, STORES, TMP, gitEnv } from './env.mjs';

const OUT = `${RAW}/09-redaction`;
const store = `${STORES}/redact`;
const repo = `${REPOS}/redact/payments-api`;
const inDir = `${TMP}/redact-input`; // our own input files; excluded from the temp-file scan
for (const d of [store, `${REPOS}/redact`, inDir, OUT]) if (existsSync(d)) throw new Error(`${d} exists`);
for (const d of [store, repo, inDir, OUT]) mkdirSync(d, { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, env: gitEnv });
execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo, env: gitEnv });

const CASES = [
  ['aws-access-key', `${'AKIA'}FAKEEXAMPLE00001`, (v) => `The deploy job used key ${v} until it was rotated.`],
  ['github-token', `ghp_${'FakeGithubTokenForPaperOnly'}${'0'.repeat(8)}1`, (v) => `CI pushes with ${v} from the bot account.`],
  ['slack-token', `${'xox'}b-${'0'.repeat(12)}-FakeSlackTokenPaper01`, (v) => `Alerts post via ${v} to the ops channel.`],
  ['google-api-key', `AIza${'FakeGoogleApiKeyForPaperOnly'}0000001`, (v) => `Maps calls are signed with ${v} in staging.`],
  ['anthropic-key', `${'sk-ant-'}api03-FAKEFAKEFAKEFAKEFAKE0001`, (v) => `The summariser reads ${v} from the vault.`],
  ['openai-key', `${'sk-proj-'}FAKEFAKEFAKEFAKEFAKE0001`, (v) => `The embedding job used ${v} during the trial.`],
  ['private-key', '-----BEGIN RSA PRIVATE KEY-----\nMIIFAKEKEYMATERIALFORPAPER0001\n-----END RSA PRIVATE KEY-----', (v) => `The signing key was pasted here by mistake:\n${v}\nIt has since been revoked.`],
  ['jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlLXVzZXIifQ.FakeSignatureForPaper0001', (v) => `A captured service token looked like ${v} in the logs.`],
  ['bearer-token', 'Bearer FakeBearerTokenForPaper0001xyz', (v) => `The gateway expects the header Authorization: ${v} on every call.`],
  ['connection-string', 'postgres://svc_user:FakePassForPaper0001@db.example.com:5432/orders', (v) => `The reporting job connects with ${v} today.`],
  ['assigned-secret', 'password = "FakeAssignedSecret0001"', (v) => `The legacy config still contains ${v} in the sample file.`],
  ['session-cookie', 'sessionid=FakeSessionCookie0001abcdef', (v) => `Reproduce the bug by sending cookie ${v} to the admin page.`],
  ['private-ip', '10.23.45.67', (v) => `The payments database listens on ${v} inside the VPC.`],
  ['internal-host', 'build-runner-0001.corp', (v) => `Nightly builds run on ${v} and take forty minutes.`],
];
// The substring that must not appear anywhere on disk (for the private key: the key material).
const needle = (kind, v) => (kind === 'private-key' ? 'MIIFAKEKEYMATERIALFORPAPER0001'
  : kind === 'connection-string' ? 'FakePassForPaper0001'
  : kind === 'assigned-secret' ? 'FakeAssignedSecret0001'
  : kind === 'bearer-token' ? 'FakeBearerTokenForPaper0001xyz'
  : kind === 'session-cookie' ? 'FakeSessionCookie0001abcdef' : v);
const TITLE_TOO = new Set(['aws-access-key', 'github-token', 'private-ip', 'internal-host']);

const nodes = CASES.map(([kind, v, body], i) => ({
  id: `secret-class-${String(i + 1).padStart(2, '0')}-${kind}`,
  type: 'system',
  title: TITLE_TOO.has(kind) ? `Note about ${v.split('\n')[0]}` : `Secret class probe ${kind}`,
  body: body(v),
}));
// Built from parts so the source holds no token-shaped literal (secret scanners flag those).
const AWS2 = `${'AKIA'}FAKEEXAMPLE00002`;
const GH2 = `${'ghp_'}FakeGithubTokenInReposField000000002`;
const ANT3 = `${'sk-ant-'}api03-fakefakefakefakefake0003`;
const ANT4 = `${'sk-ant-'}api03-fakefakefakefakefake0004`;
const extra = [
  { probe: 'secret in `source` field', needle: AWS2,
    node: { id: 'probe-source-field', type: 'system', title: 'Probe of the source field', body: 'Body is clean.', source: AWS2 } },
  { probe: 'secret in `repos` field', needle: GH2,
    node: { id: 'probe-repos-field', type: 'system', title: 'Probe of the repos field', body: 'Body is clean.', repos: [GH2] } },
  { probe: 'secret-shaped `id`', needle: ANT3,
    node: { id: ANT3, type: 'system', title: 'Probe of the id field', body: 'Body is clean.' } },
  { probe: 'secret-shaped edge `dst` (added after v0.9.2)', needle: ANT4,
    node: { id: 'probe-edge-dst', type: 'system', title: 'Probe of an edge target', body: 'Body is clean.', edges: [{ rel: 'depends-on', dst: ANT4 }] } },
  { probe: 'RFC 5737 documentation IP in body (not a private range)', needle: '192.0.2.44',
    node: { id: 'probe-rfc5737-ip', type: 'system', title: 'Probe of a documentation IP', body: 'The load balancer health check hits 192.0.2.44 every ten seconds.' } },
  { probe: 'third-party email in body', needle: 'jane.fake@example.org',
    node: { id: 'probe-email', type: 'system', title: 'Probe of an email address', body: 'Escalations go to jane.fake@example.org after hours.' } },
];

writeFileSync(`${inDir}/classes.json`, JSON.stringify(nodes));
writeFileSync(`${inDir}/extra.json`, JSON.stringify(extra.map((e) => e.node)));
writeFileSync(`${OUT}/input-values.json`, JSON.stringify({ classes: CASES.map(([k, v]) => ({ kind: k, value: v, needle: needle(k, v) })), extra: extra.map(({ probe, needle: nd }) => ({ probe, needle: nd })) }, null, 2));

const tmpBefore = new Set(readdirSync(TMP, { recursive: true }));
const w1 = am(store, repo, ['write', '--from-json', `${inDir}/classes.json`, '--json'], `${OUT}/write-classes.txt`);
am(store, repo, ['write', '--from-json', `${inDir}/classes.json`], `${OUT}/write-classes-text-rerun.txt`); // text form (idempotent upsert)
const w2 = am(store, repo, ['write', '--from-json', `${inDir}/extra.json`, '--json'], `${OUT}/write-extra.txt`);
am(store, repo, ['compact'], `${OUT}/compact.txt`);
am(store, repo, ['view', '--no-open'], `${OUT}/view.txt`);
am(store, repo, ['export', '--scope', 'all', '--out', `${store}/export-all.json`], `${OUT}/export.txt`);
am(store, repo, ['search', 'redacted'], `${OUT}/search-redacted.txt`);
const tmpAfter = readdirSync(TMP, { recursive: true }).filter((f) => !tmpBefore.has(f) && !f.startsWith('redact-input'));

const files = readdirSync(store, { recursive: true }).map((f) => `${store}/${f}`).filter((f) => statSync(f).isFile());
const leftovers = files.filter((f) => /\.tmp$/.test(f));
const hits = (nd) => files.filter((f) => readFileSync(f).includes(Buffer.from(nd)));

const written = JSON.parse(w1.stdout).written;
const rows = CASES.map(([kind, v], i) => {
  const w = written.find((x) => x.id === nodes[i].id);
  const md = readFileSync(`${store}/notes/system/${nodes[i].id}.md`, 'utf8');
  return {
    kind, findings: w.redacted.map((f) => `${f.count}x ${f.kind}`).join(', '),
    marker_in_note: md.includes(`<redacted:${kind}>`),
    raw_value_files: hits(needle(kind, v)).map((f) => f.slice(store.length + 1)),
  };
});
const extraWritten = JSON.parse(w2.stdout);
const cliOutputs = [w1, w2].map((r) => r.stdout + r.stderr).join('\n');
const extraRows = extra.map((e) => {
  const ok = extraWritten.written.find((x) => x.id === e.node.id || x.id === e.node.id.toLowerCase());
  // Since 0.9.3 a refused note's id is printed redacted, so match either form.
  const bad = extraWritten.failed.find((x) => x.id === e.node.id || x.id === redact(String(e.node.id)).text);
  const onDisk = hits(e.needle).map((f) => f.slice(store.length + 1));
  const outcome = bad ? 'refused (write failed for this note)'
    : ok && ok.redacted?.length ? 'written, redacted' : ok ? 'written, not redacted' : 'not in written or failed';
  return {
    probe: e.probe, needle: e.needle,
    raw_value_reached_disk: onDisk.length ? 'YES' : 'no',
    write_outcome: outcome,
    findings: ok ? (ok.redacted ?? []).map((f) => `${f.count}x ${f.kind}`).join(', ') || '[]' : null,
    errors: bad ? bad.errors : null,
    raw_value_files: onDisk,
    raw_value_echoed_in_cli_output: cliOutputs.includes(e.needle),
  };
});
const summary = {
  write_exit_codes: { classes: w1.status, extra: w2.status },
  store_files_scanned: files.map((f) => `${f.slice(store.length + 1)} (${statSync(f).size} B)`),
  leftover_tmp_files_in_store: leftovers,
  new_files_in_cli_TMPDIR: tmpAfter,
  new_files_in_cli_TMPDIR_containing_a_raw_value: tmpAfter.filter((f) => {
    const p = `${TMP}/${f}`;
    if (!statSync(p).isFile()) return false;
    const b = readFileSync(p);
    return [...CASES.map(([k, v]) => needle(k, v)), ...extra.map((e) => e.needle)].some((nd) => b.includes(Buffer.from(nd)));
  }),
  classes: rows,
  classes_with_raw_value_on_disk: rows.filter((r) => r.raw_value_files.length).length,
  extra_probes: extraRows,
  extra_probes_verdict: extraRows.map((r) => `${r.raw_value_reached_disk === 'YES' ? 'RAW VALUE ON DISK' : 'raw value not on disk'} | ${r.write_outcome} | ${r.probe}`),
};
writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));

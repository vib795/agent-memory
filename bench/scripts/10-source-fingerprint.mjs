// Measurement 10: source fingerprint, so a later check can compare this tree with a published
// npm tarball. sha256 of every regular file under src/ and skills/ (relative path, bytewise
// sorted; .DS_Store excluded), and one combined hash = sha256 of the listing lines
// "<sha256>  <path>\n", i.e. the same value as, from the repo root or an unpacked tarball's
// package/ directory:
//   find src skills -type f ! -name .DS_Store | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { OUT, REPO } from './env.mjs';

const files = [];
const walk = (rel) => {
  for (const name of readdirSync(`${REPO}/${rel}`)) {
    const p = `${rel}/${name}`;
    const st = statSync(`${REPO}/${p}`);
    if (st.isDirectory()) walk(p); else if (st.isFile() && name !== '.DS_Store') files.push(p);
  }
};
walk('src'); walk('skills');
files.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const lines = files.map((p) => `${sha(readFileSync(`${REPO}/${p}`))}  ${p}\n`);
const combined = sha(lines.join(''));
const version = JSON.parse(readFileSync(`${REPO}/package.json`, 'utf8')).version;
const text = `# source fingerprint: package.json version ${version}; ${files.length} files under src/ and skills/\n` +
  '# per-file sha256 (bytewise-sorted relative paths, .DS_Store excluded):\n' + lines.join('') +
  `# combined sha256 of the listing above (= find src skills -type f ! -name .DS_Store | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256):\n` +
  `combined ${combined}\n`;
writeFileSync(`${OUT}/10-source-fingerprint.txt`, text);
writeFileSync(`${OUT}/10-source-fingerprint.json`, `${JSON.stringify({ version, files: files.length, combined_sha256: combined, per_file: Object.fromEntries(lines.map((l) => [l.slice(66, -1), l.slice(0, 64)])) }, null, 2)}\n`);
console.log(`source fingerprint: ${files.length} files, combined ${combined}`);

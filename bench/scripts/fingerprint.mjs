// Metadata-only fingerprint (path|size|mtime-seconds, from lstat) of the real agent-memory
// store and agent skill/prompt dirs. Reads directory listings and lstat only, never file
// contents, never follows symlinks, writes nothing there. Paths are printed with $HOME as ~.
// usage: node fingerprint.mjs > listing.txt
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';

const H = process.env.HOME || homedir();
const DIRS = [
  '.agents', '.claude/skills', '.codex/skills', '.copilot/skills',
  'Library/Application Support/Code/User/prompts', 'Library/Application Support/Code - Insiders/User/prompts', // macOS
  '.config/Code/User/prompts', '.config/Code - Insiders/User/prompts', // Linux
];
const out = [];
const rec = (p) => {
  let st;
  try { st = lstatSync(p); } catch { return; }
  out.push(`${p.replace(H, '~')}|${st.size}|${Math.floor(st.mtimeMs / 1000)}`);
  if (st.isDirectory()) {
    let names = [];
    try { names = readdirSync(p); } catch { return; }
    for (const n of names) rec(`${p}/${n}`);
  }
};
for (const d of DIRS) {
  const p = `${H}/${d}`;
  if (existsSync(p)) rec(p); else out.push(`ABSENT ~/${d}`);
}
out.sort();
process.stdout.write(`${out.join('\n')}\n`);

// List every import specifier in src/: static `import ... from` / `export ... from` statements
// (multi-line aware, anchored at line start so prose in comments is not matched), bare
// `import 'x'`, and dynamic import('x').
import { readFileSync, readdirSync } from 'node:fs';
const dir = process.argv[2];
const counts = new Map();
for (const f of readdirSync(dir).filter((f) => f.endsWith('.js')).sort()) {
  const src = readFileSync(`${dir}/${f}`, 'utf8');
  const res = [
    /^[ \t]*(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/gm,
    /^[ \t]*import\s*['"]([^'"]+)['"]/gm,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of res) for (const m of src.matchAll(re)) {
    const k = m[1];
    counts.set(k, (counts.get(k) || 0) + 1);
    console.log(`${f}: ${k}`);
  }
}
console.log('--- unique specifiers (count of import statements) ---');
for (const [k, v] of [...counts].sort()) console.log(`${String(v).padStart(3)} ${k}`);
const ext = [...counts.keys()].filter((k) => !k.startsWith('node:') && !k.startsWith('./'));
console.log(`--- specifiers that are neither node: built-ins nor ./relative: ${ext.length ? ext.join(', ') : '(none)'}`);
console.log(`--- distinct node: built-ins: ${[...counts.keys()].filter((k) => k.startsWith('node:')).sort().join(' ')}`);

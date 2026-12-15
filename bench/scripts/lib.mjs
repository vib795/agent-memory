// Run the CLI in the sandbox and save the exact invocation + raw output.
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { amEnv, BIN, portable } from './env.mjs';

export function am(store, cwd, args, saveTo) {
  const env = amEnv(store); // throws for a store outside $BENCH_WORK/stores
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, env, encoding: 'utf8', maxBuffer: 1 << 28 });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  if (saveTo) {
    mkdirSync(dirname(saveTo), { recursive: true });
    const argv = args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
    writeFileSync(saveTo,
      `# invocation: AGENT_MEMORY_HOME=${portable(store)} AGENT_MEMORY_ENGAGEMENT=default node <repo>/src/bin.js ${portable(argv)}\n` +
      `# cwd: ${portable(cwd)}\n# exit: ${r.status}\n# stdout bytes: ${Buffer.byteLength(r.stdout)}  stdout chars: ${r.stdout.length}\n` +
      `# ---- stdout ----\n${r.stdout}# ---- stderr ----\n${r.stderr}`);
  }
  return { ...r, ms };
}
export const approxTokens = (chars) => Math.round(chars / 4);

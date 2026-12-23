#!/usr/bin/env node
// Runs the native TypeScript 7 compiler. `typescript` in this repo resolves to the TS 6 JS API
// (needed by typescript-eslint / svelte-check / drizzle-kit); see docs/DECISIONS.md.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
const require = createRequire(import.meta.url);
const pkgDir = dirname(require.resolve('typescript7/package.json'));
const r = spawnSync(process.execPath, [join(pkgDir, 'bin', 'tsc'), ...process.argv.slice(2)], {
  stdio: 'inherit',
});
process.exit(r.status ?? 1);

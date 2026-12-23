/**
 * Mints a per-repo API token for `POST /api/runs`:
 *   pnpm --filter @air/orchestrator create-token acme/shop "GitLab CI"
 * The plaintext is printed once; only its hash is stored.
 */
import { createApiToken, createDb, upsertRepo } from '@air/db';
import { loadEnv } from '@air/shared';
import { z } from 'zod';

const [full, label = 'ci'] = process.argv.slice(2);
const [owner, name] = (full ?? '').split('/');
if (!owner || !name) {
  console.error('usage: create-token <owner/repo> [label]');
  process.exit(1);
}
const env = loadEnv(z.object({ DATABASE_URL: z.string().min(1) }));
const h = createDb(env.DATABASE_URL);
const repo = await upsertRepo(h.db, { owner, name });
const token = await createApiToken(h.db, repo.id, label);
console.log(
  `Token for ${owner}/${name} (${label}):\n\n  ${token}\n\nStore it as a CI secret; it will not be shown again.`,
);
await h.close();

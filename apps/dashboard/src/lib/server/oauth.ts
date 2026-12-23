import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

export const OAUTH_COOKIE = 'air_oauth';
export const OAuthState = z.object({
  provider: z.enum(['slack', 'clickup', 'openrouter']),
  state: z.string().min(16),
  verifier: z.string().optional(),
  workspaceId: z.uuid(),
  repoId: z.uuid().nullable(),
});
export type OAuthState = z.infer<typeof OAuthState>;

export const newState = () => randomBytes(24).toString('base64url');
/** PKCE (RFC 7636): 43–128 char verifier, S256 challenge. */
export function pkce() {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

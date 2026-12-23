// Environment variables for the dashboard (SvelteKit 3 explicit env: `$app/env/private` / `$app/env/public`).
import { defineEnvVars } from '@sveltejs/kit/env';
import { z } from 'zod';

const optional = z
  .string()
  .optional()
  .transform((v) => (v ? v : undefined));

export const variables = defineEnvVars({
  ORCHESTRATOR_URL: { schema: z.string().url().default('http://localhost:4100') },
  INTERNAL_API_SECRET: { schema: z.string().min(32) },
  AUTH_SECRET: { schema: z.string().min(16) },
  GITHUB_CLIENT_ID: { schema: optional },
  GITHUB_CLIENT_SECRET: { schema: optional },
  /** Optional Google sign-in (Phase 9.1). Google users get workspaces but no GitHub repo permissions. */
  GOOGLE_CLIENT_ID: { schema: optional },
  GOOGLE_CLIENT_SECRET: { schema: optional },
  GITHUB_API_BASE: { schema: z.string().url().default('https://api.github.com') },
  /** Local development only: sign in without GitHub as this login. Ignored in production builds. */
  DEV_LOGIN: { schema: optional },
  NODE_ENV: { schema: z.string().default('development') },
  /** Browser-facing WebSocket base of the orchestrator (wss://… in production). */
  PUBLIC_ORCHESTRATOR_WS_URL: { schema: z.string().default('ws://localhost:4100'), public: true },
});

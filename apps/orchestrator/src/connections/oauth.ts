// Phase 9.2 OAuth: Slack (v2 bot install), ClickUp, OpenRouter (PKCE, no client secret).
// The dashboard sends the browser to the provider and receives the callback; the code is exchanged here,
// where the client secrets live, and the token goes straight into an encrypted connection.
import { z } from 'zod';
import { requestJson } from '../review/http.ts';

export const OAuthProvider = z.enum(['slack', 'clickup', 'openrouter']);
export type OAuthProvider = z.infer<typeof OAuthProvider>;

export interface OAuthEnv {
  slackClientId?: string | undefined;
  slackClientSecret?: string | undefined;
  clickupClientId?: string | undefined;
  clickupClientSecret?: string | undefined;
  slackApiBase: string;
  clickupApiBase: string;
  openrouterBase?: string;
}

/** Bot scopes for posting review summaries and checking channel membership. */
export const SLACK_SCOPES = 'chat:write,channels:read,groups:read';

/** What the dashboard needs to build authorize URLs (public client ids only). */
export function oauthClients(e: OAuthEnv) {
  return {
    slack:
      e.slackClientId && e.slackClientSecret ? { clientId: e.slackClientId, scopes: SLACK_SCOPES } : null,
    clickup: e.clickupClientId && e.clickupClientSecret ? { clientId: e.clickupClientId } : null,
    openrouter: { pkce: true as const },
  };
}

export async function exchangeOAuthCode(
  provider: OAuthProvider,
  b: { code: string; redirectUri: string; codeVerifier?: string | undefined },
  e: OAuthEnv,
): Promise<{ secret: string; account?: string }> {
  const once = { retries: 0 };
  switch (provider) {
    case 'slack': {
      if (!e.slackClientId || !e.slackClientSecret) throw new Error('Slack OAuth is not configured');
      const r = await requestJson<{
        ok: boolean;
        error?: string;
        access_token?: string;
        team?: { name?: string };
      }>(
        `${e.slackApiBase}/oauth.v2.access`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: e.slackClientId,
            client_secret: e.slackClientSecret,
            code: b.code,
            redirect_uri: b.redirectUri,
          }).toString(),
        },
        once,
      );
      if (!r.ok || !r.access_token) throw new Error(`Slack: ${r.error ?? 'no token returned'}`);
      return { secret: r.access_token, ...(r.team?.name ? { account: r.team.name } : {}) };
    }
    case 'clickup': {
      if (!e.clickupClientId || !e.clickupClientSecret) throw new Error('ClickUp OAuth is not configured');
      const q = new URLSearchParams({
        client_id: e.clickupClientId,
        client_secret: e.clickupClientSecret,
        code: b.code,
      });
      const r = await requestJson<{ access_token?: string }>(
        `${e.clickupApiBase}/oauth/token?${q}`,
        { method: 'POST' },
        once,
      );
      if (!r.access_token) throw new Error('ClickUp: no token returned');
      return { secret: r.access_token };
    }
    case 'openrouter': {
      if (!b.codeVerifier) throw new Error('OpenRouter: missing PKCE verifier');
      const r = await requestJson<{ key?: string }>(
        `${e.openrouterBase ?? 'https://openrouter.ai/api/v1'}/auth/keys`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            code: b.code,
            code_verifier: b.codeVerifier,
            code_challenge_method: 'S256',
          }),
        },
        once,
      );
      if (!r.key) throw new Error('OpenRouter: no key returned');
      return { secret: r.key };
    }
  }
}

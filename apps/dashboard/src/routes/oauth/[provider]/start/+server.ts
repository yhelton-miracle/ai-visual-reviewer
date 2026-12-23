import { error } from '@sveltejs/kit';
import { externalRedirect } from '#lib/server/http.ts';
import { z } from 'zod';
import { tenancy } from '#lib/server/orchestrator.ts';
import { newState, OAUTH_COOKIE, pkce, type OAuthState } from '#lib/server/oauth.ts';
import { requireWorkspace } from '#lib/server/workspace.ts';
import type { RequestHandler } from './$types';

/** Sends the browser to the provider's consent screen. Admins only; the scope can be one repo. */
export const GET: RequestHandler = async (event) => {
  const provider = z.enum(['slack', 'clickup', 'openrouter']).safeParse(event.params.provider);
  const q = z
    .object({ workspaceId: z.uuid(), repoId: z.uuid().optional() })
    .safeParse(Object.fromEntries(event.url.searchParams));
  if (!provider.success || !q.success) error(400, 'invalid request');
  const { uid } = await requireWorkspace(event, q.data.workspaceId, 'admin');
  const { oauth } = await tenancy.connections(uid, q.data.workspaceId);

  const st: OAuthState = {
    provider: provider.data,
    state: newState(),
    workspaceId: q.data.workspaceId,
    repoId: q.data.repoId ?? null,
  };
  const callback = new URL(`/oauth/${provider.data}/callback`, event.url.origin);
  let target: URL;
  if (provider.data === 'slack') {
    if (!oauth.slack)
      error(404, 'Slack sign-in is not configured on this server. Paste a bot token instead.');
    target = new URL('https://slack.com/oauth/v2/authorize');
    target.search = new URLSearchParams({
      client_id: oauth.slack.clientId,
      scope: oauth.slack.scopes,
      redirect_uri: callback.toString(),
      state: st.state,
    }).toString();
  } else if (provider.data === 'clickup') {
    if (!oauth.clickup)
      error(404, 'ClickUp sign-in is not configured on this server. Paste an API token instead.');
    target = new URL('https://app.clickup.com/api');
    target.search = new URLSearchParams({
      client_id: oauth.clickup.clientId,
      redirect_uri: callback.toString(),
      state: st.state,
    }).toString();
  } else {
    // OpenRouter PKCE: it does not echo `state`, so it rides on the callback URL.
    const p = pkce();
    st.verifier = p.verifier;
    callback.searchParams.set('state', st.state);
    target = new URL('https://openrouter.ai/auth');
    target.search = new URLSearchParams({
      callback_url: callback.toString(),
      code_challenge: p.challenge,
      code_challenge_method: 'S256',
    }).toString();
  }
  event.cookies.set(OAUTH_COOKIE, JSON.stringify(st), {
    path: '/oauth',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 600,
  });
  return externalRedirect(303, target.toString());
};

import { error, redirect } from '@sveltejs/kit';
import { OrchestratorError, tenancy } from '#lib/server/orchestrator.ts';
import { OAUTH_COOKIE, OAuthState } from '#lib/server/oauth.ts';
import { uid } from '#lib/server/workspace.ts';
import type { RequestHandler } from './$types';

/** Provider redirect target: checks `state`, then the orchestrator exchanges the code and stores the token. */
export const GET: RequestHandler = async (event) => {
  const raw = event.cookies.get(OAUTH_COOKIE);
  event.cookies.delete(OAUTH_COOKIE, { path: '/oauth' });
  let st: OAuthState;
  try {
    st = OAuthState.parse(JSON.parse(raw ?? 'null'));
  } catch {
    error(400, 'This sign-in link expired. Start again from Connections.');
  }
  const back = (q: string) => `/workspaces/${st.workspaceId}/connections?${q}`;
  const sp = event.url.searchParams;
  if (st.provider !== event.params.provider || sp.get('state') !== st.state)
    error(400, 'OAuth state mismatch');
  if (sp.get('error')) redirect(303, back(`error=${encodeURIComponent(sp.get('error') ?? 'denied')}`));
  const code = sp.get('code');
  if (!code) error(400, 'missing code');
  const redirectUri = new URL(`/oauth/${st.provider}/callback`, event.url.origin).toString();
  try {
    await tenancy.oauthExchange(uid(event), st.provider, {
      workspaceId: st.workspaceId,
      repoId: st.repoId,
      code,
      redirectUri,
      ...(st.verifier ? { codeVerifier: st.verifier } : {}),
    });
  } catch (e) {
    const msg =
      e instanceof OrchestratorError ? ((e.body as { error?: string } | null)?.error ?? e.message) : 'failed';
    redirect(303, back(`error=${encodeURIComponent(msg)}`));
  }
  redirect(303, back(`connected=${st.provider}`));
};

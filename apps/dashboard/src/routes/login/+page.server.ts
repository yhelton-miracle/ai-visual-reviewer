import { redirect } from '@sveltejs/kit';
import { DEV_LOGIN } from '$app/env/private';
import { devLoginEnabled, githubEnabled } from '#lib/server/auth.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, url }) => {
  const next = url.searchParams.get('next') ?? '/';
  const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '/';
  if (locals.user) redirect(303, safeNext);
  return {
    github: githubEnabled(),
    devLogin: devLoginEnabled() ? (DEV_LOGIN ?? null) : null,
    csrfToken: locals.csrfToken,
    next: safeNext,
    error: url.searchParams.get('error'),
    deleted: url.searchParams.get('deleted') === '1',
  };
};

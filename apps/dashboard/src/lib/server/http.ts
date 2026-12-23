/**
 * Redirect to another origin (a provider's consent screen, a presigned storage URL). SvelteKit 3's
 * `redirect()` refuses external targets, so build the response by hand. Only http(s) URLs are allowed.
 */
export function externalRedirect(status: 302 | 303, url: string): Response {
  const target = new URL(url);
  if (target.protocol !== 'https:' && target.protocol !== 'http:')
    throw new Error('unsupported redirect URL');
  return new Response(null, {
    status,
    headers: { location: target.toString(), 'cache-control': 'no-store' },
  });
}

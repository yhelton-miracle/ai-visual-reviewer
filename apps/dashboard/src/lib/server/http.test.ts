import { describe, expect, it } from 'vitest';
import { externalRedirect } from './http.ts';

describe('externalRedirect', () => {
  it('redirects to another origin (SvelteKit redirect() refuses this)', () => {
    const r = externalRedirect(302, 'http://localhost:9300/bucket/a.jpg?X-Amz-Signature=x');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('http://localhost:9300/bucket/a.jpg?X-Amz-Signature=x');
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses non-http schemes', () => {
    expect(() => externalRedirect(303, 'javascript:alert(1)')).toThrow();
  });
});

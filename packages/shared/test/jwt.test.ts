import { describe, expect, it } from 'vitest';
import { signJwt, verifyJwt, ViewerClaims, WorkerClaims, JwtError } from '../src/jwt.ts';

const SECRET = 'x'.repeat(32);

describe('jwt', () => {
  it('round-trips viewer claims', () => {
    const t = signJwt({ kind: 'viewer', sub: 'octo', runId: 'r1', role: 'reviewer' }, SECRET, 60);
    const c = verifyJwt(t, SECRET, ViewerClaims);
    expect(c).toMatchObject({ sub: 'octo', runId: 'r1', role: 'reviewer' });
  });
  it('rejects wrong secret, tampering, wrong kind and expiry', () => {
    const t = signJwt({ kind: 'viewer', sub: 'octo', runId: 'r1', role: 'viewer' }, SECRET, 60);
    expect(() => verifyJwt(t, 'y'.repeat(32), ViewerClaims)).toThrow(JwtError);
    const [h, , s] = t.split('.');
    const forged = Buffer.from(
      JSON.stringify({ kind: 'viewer', sub: 'octo', runId: 'r1', role: 'reviewer', iat: 0, exp: 9e9 }),
    ).toString('base64url');
    expect(() => verifyJwt(`${h}.${forged}.${s}`, SECRET, ViewerClaims)).toThrow(/signature/);
    expect(() => verifyJwt(t, SECRET, WorkerClaims)).toThrow(/claims/);
    const old = signJwt({ kind: 'worker', runId: 'r1' }, SECRET, -10);
    expect(() => verifyJwt(old, SECRET, WorkerClaims)).toThrow(/expired/);
  });
});

// Minimal HS256 JWT (node only — import from "@air/shared/jwt", never from browser code).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ViewerRole } from './enums.ts';

export const ViewerClaims = z.object({
  kind: z.literal('viewer'),
  sub: z.string().min(1), // GitHub login
  runId: z.string(),
  role: ViewerRole,
  exp: z.number(),
  iat: z.number(),
});
export type ViewerClaims = z.infer<typeof ViewerClaims>;

export const WorkerClaims = z.object({
  kind: z.literal('worker'),
  runId: z.string(),
  exp: z.number(),
  iat: z.number(),
});
export type WorkerClaims = z.infer<typeof WorkerClaims>;

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const HEADER = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

export function signJwt<T extends object>(claims: T, secret: string, ttlSec: number): string {
  const now = Math.floor(Date.now() / 1000);
  const body = b64(JSON.stringify({ ...claims, iat: now, exp: now + ttlSec }));
  const sig = createHmac('sha256', secret).update(`${HEADER}.${body}`).digest('base64url');
  return `${HEADER}.${body}.${sig}`;
}

export class JwtError extends Error {}

export function verifyJwt<S extends z.ZodType>(token: string, secret: string, schema: S): z.infer<S> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new JwtError('malformed token');
  const [h, b, sig] = parts as [string, string, string];
  if (h !== HEADER) throw new JwtError('unsupported token header');
  const expected = createHmac('sha256', secret).update(`${h}.${b}`).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    throw new JwtError('bad signature');
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(b, 'base64url').toString('utf8'));
  } catch {
    throw new JwtError('bad payload');
  }
  const r = schema.safeParse(payload);
  if (!r.success) throw new JwtError('unexpected claims');
  const exp = (r.data as { exp: number }).exp;
  if (exp * 1000 < Date.now()) throw new JwtError('token expired');
  return r.data;
}

export const VIEWER_TOKEN_TTL_SEC = 600;
export const WORKER_TOKEN_TTL_SEC = 12 * 3600;

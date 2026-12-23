import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Db } from './client.ts';
import { repoSecrets } from './schema.ts';

/** AES-256-GCM. Layout: [12-byte IV][16-byte tag][ciphertext]. */
export function encryptSecret(plain: string, keyHex: string): Buffer {
  const key = Buffer.from(keyHex, 'hex');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

export function decryptSecret(blob: Buffer, keyHex: string): string {
  const key = Buffer.from(keyHex, 'hex');
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]).toString('utf8');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function setRepoSecret(db: Db, repoId: string, name: string, value: string, keyHex: string) {
  await db
    .insert(repoSecrets)
    .values({ repoId, name, valueEncrypted: encryptSecret(value, keyHex) })
    .onConflictDoUpdate({
      target: [repoSecrets.repoId, repoSecrets.name],
      set: { valueEncrypted: encryptSecret(value, keyHex) },
    });
}

export async function deleteRepoSecret(db: Db, repoId: string, name: string) {
  await db.delete(repoSecrets).where(and(eq(repoSecrets.repoId, repoId), eq(repoSecrets.name, name)));
}

/** Names only — values are never returned to the dashboard. */
export async function listRepoSecretNames(db: Db, repoId: string): Promise<string[]> {
  const rows = await db
    .select({ name: repoSecrets.name })
    .from(repoSecrets)
    .where(eq(repoSecrets.repoId, repoId));
  return rows.map((r) => r.name).sort();
}

/** Worker-only: decrypted values for the given names. */
export async function loadRepoSecrets(db: Db, repoId: string, keyHex: string): Promise<Map<string, string>> {
  const rows = await db.select().from(repoSecrets).where(eq(repoSecrets.repoId, repoId));
  return new Map(rows.map((r) => [r.name, decryptSecret(r.valueEncrypted, keyHex)]));
}

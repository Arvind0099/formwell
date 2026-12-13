import { randomToken, sha256Hex } from '../lib/crypto';

export type EmailTokenPurpose = 'verify' | 'reset';

const TTL_MS: Record<EmailTokenPurpose, number> = {
  verify: 3 * 24 * 60 * 60 * 1000,
  reset: 60 * 60 * 1000,
};

/** Creates a single-use token (replacing older ones for the same purpose) and returns the raw value to email. */
export async function createEmailToken(db: D1Database, userId: string, purpose: EmailTokenPurpose): Promise<string> {
  const token = randomToken(32);
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM email_tokens WHERE user_id = ?1 AND purpose = ?2').bind(userId, purpose),
    db
      .prepare('INSERT INTO email_tokens (id, user_id, purpose, expires_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(await sha256Hex(token), userId, purpose, now + TTL_MS[purpose], now),
  ]);
  return token;
}

/** Consumes a token. Returns the user id when it was valid and unexpired, otherwise null. */
export async function consumeEmailToken(db: D1Database, token: string, purpose: EmailTokenPurpose): Promise<string | null> {
  if (!token || token.length > 100) return null;
  const row = await db
    .prepare('DELETE FROM email_tokens WHERE id = ?1 AND purpose = ?2 RETURNING user_id, expires_at')
    .bind(await sha256Hex(token), purpose)
    .first<{ user_id: string; expires_at: number }>();
  if (!row || row.expires_at <= Date.now()) return null;
  return row.user_id;
}

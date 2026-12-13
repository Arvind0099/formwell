import { randomToken, sha256Hex } from '../lib/crypto';
import type { UserRow } from './users';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Sessions are extended when less than this much lifetime remains. */
const RENEW_BELOW_MS = 15 * 24 * 60 * 60 * 1000;

export interface NewSession {
  token: string;
  id: string;
  expiresAt: number;
}

export async function createSession(
  db: D1Database,
  userId: string,
  meta: { ipHash: string | null; userAgent: string | null },
): Promise<NewSession> {
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  await db
    .prepare('INSERT INTO sessions (id, user_id, expires_at, created_at, ip_hash, user_agent) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(id, userId, expiresAt, now, meta.ipHash, meta.userAgent?.slice(0, 300) ?? null)
    .run();
  return { token, id, expiresAt };
}

/** Resolves a cookie token to its user, renewing the session when it is getting old. */
export async function findSessionUser(
  db: D1Database,
  token: string,
): Promise<{ sessionId: string; user: UserRow; renewedExpiresAt: number | null } | null> {
  if (!token || token.length > 100) return null;
  const id = await sha256Hex(token);
  const now = Date.now();
  const row = await db
    .prepare('SELECT s.expires_at AS session_expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?1 AND s.expires_at > ?2')
    .bind(id, now)
    .first<UserRow & { session_expires_at: number }>();
  if (!row) return null;
  const { session_expires_at: expiresAt, ...user } = row;
  let renewedExpiresAt: number | null = null;
  if (expiresAt - now < RENEW_BELOW_MS) {
    renewedExpiresAt = now + SESSION_TTL_MS;
    await db.prepare('UPDATE sessions SET expires_at = ?2 WHERE id = ?1').bind(id, renewedExpiresAt).run();
  }
  return { sessionId: id, user, renewedExpiresAt };
}

export async function deleteSession(db: D1Database, sessionId: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE id = ?1').bind(sessionId).run();
}

/** Signs the user out everywhere, optionally keeping the current session. */
export async function deleteUserSessions(db: D1Database, userId: string, exceptSessionId?: string): Promise<void> {
  await db
    .prepare('DELETE FROM sessions WHERE user_id = ?1 AND id != ?2')
    .bind(userId, exceptSessionId ?? '')
    .run();
}

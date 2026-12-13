import { randomId, randomToken, sha256Hex } from '../lib/crypto';
import type { UserRow } from './users';

export const API_KEY_PREFIX = 'fw_live_';
export const MAX_API_KEYS = 10;

export interface ApiKeyRow {
  id: string;
  user_id: string;
  name: string;
  key_hash: string;
  prefix: string;
  last_used_at: number | null;
  created_at: number;
}

export interface ApiKeyDTO {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: number | null;
  createdAt: number;
}

export function toApiKeyDTO(row: ApiKeyRow): ApiKeyDTO {
  return { id: row.id, name: row.name, prefix: row.prefix, lastUsedAt: row.last_used_at, createdAt: row.created_at };
}

export async function listApiKeys(db: D1Database, userId: string): Promise<ApiKeyRow[]> {
  const { results } = await db.prepare('SELECT * FROM api_keys WHERE user_id = ?1 ORDER BY created_at DESC').bind(userId).all<ApiKeyRow>();
  return results;
}

/** Creates a key. The raw key is returned once and only its hash is stored. */
export async function createApiKey(db: D1Database, userId: string, name: string): Promise<{ key: string; row: ApiKeyRow }> {
  const key = `${API_KEY_PREFIX}${randomToken(24)}`;
  const row: ApiKeyRow = {
    id: `key_${randomId(12)}`,
    user_id: userId,
    name: name.trim(),
    key_hash: await sha256Hex(key),
    prefix: key.slice(0, API_KEY_PREFIX.length + 4),
    last_used_at: null,
    created_at: Date.now(),
  };
  await db
    .prepare('INSERT INTO api_keys (id, user_id, name, key_hash, prefix, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(row.id, row.user_id, row.name, row.key_hash, row.prefix, row.created_at)
    .run();
  return { key, row };
}

export async function deleteApiKey(db: D1Database, userId: string, id: string): Promise<boolean> {
  const result = await db.prepare('DELETE FROM api_keys WHERE id = ?1 AND user_id = ?2').bind(id, userId).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function findUserByApiKey(db: D1Database, key: string): Promise<UserRow | null> {
  if (!key.startsWith(API_KEY_PREFIX) || key.length > 100) return null;
  const hash = await sha256Hex(key);
  const user = await db
    .prepare('SELECT u.* FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.key_hash = ?1')
    .bind(hash)
    .first<UserRow>();
  if (user) await db.prepare('UPDATE api_keys SET last_used_at = ?2 WHERE key_hash = ?1').bind(hash, Date.now()).run();
  return user;
}

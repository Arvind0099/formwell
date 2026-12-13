export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
}

/**
 * Fixed-window counter stored in D1. One upsert per call, so it is cheap and atomic.
 * `key` should already identify the subject (e.g. "login:<emailhash>:<iphash>").
 */
export async function consumeRateLimit(
  db: D1Database,
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): Promise<RateLimitResult> {
  const windowStart = now - (now % windowMs);
  const resetAt = windowStart + windowMs;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, count, expires_at) VALUES (?1, 1, ?2)
       ON CONFLICT(key) DO UPDATE SET count = count + 1 RETURNING count`,
    )
    .bind(`${key}:${windowStart}`, resetAt)
    .first<{ count: number }>();
  const count = row?.count ?? 1;
  return { allowed: count <= limit, remaining: Math.max(0, limit - count), resetAt };
}

export async function purgeExpiredRateLimits(db: D1Database, now: number = Date.now()): Promise<void> {
  await db.prepare('DELETE FROM rate_limits WHERE expires_at < ?1').bind(now).run();
}

const CLAIM_KEEP_MS = 2 * 86_400_000;

/**
 * Claims `name` for the current UTC day. Returns true for exactly one caller per day, across all isolates,
 * so a job can run daily without a cron trigger. The claim row expires with the other rate-limit rows.
 */
export async function claimDailyRun(db: D1Database, name: string, now: number = Date.now()): Promise<boolean> {
  const day = new Date(now).toISOString().slice(0, 10);
  const result = await db
    .prepare('INSERT INTO rate_limits (key, count, expires_at) VALUES (?1, 1, ?2) ON CONFLICT(key) DO NOTHING')
    .bind(`daily:${name}:${day}`, now + CLAIM_KEEP_MS)
    .run();
  return result.meta.changes === 1;
}

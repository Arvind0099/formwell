import { randomId } from '../lib/crypto';
import { currentPeriod } from '../lib/plans';

export type SubmissionData = Record<string, string>;

export interface SubmissionRow {
  id: string;
  form_id: string;
  data: string;
  is_spam: number;
  spam_reason: string | null;
  ip_hash: string | null;
  user_agent: string | null;
  referrer: string | null;
  country: string | null;
  webhook_status: string | null;
  created_at: number;
}

export interface SubmissionDTO {
  id: string;
  formId: string;
  data: SubmissionData;
  isSpam: boolean;
  spamReason: string | null;
  userAgent: string | null;
  referrer: string | null;
  country: string | null;
  webhookStatus: string | null;
  createdAt: number;
}

function parseData(text: string): SubmissionData {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as SubmissionData) : {};
  } catch {
    return {};
  }
}

export function toSubmissionDTO(row: SubmissionRow): SubmissionDTO {
  return {
    id: row.id,
    formId: row.form_id,
    data: parseData(row.data),
    isSpam: row.is_spam === 1,
    spamReason: row.spam_reason,
    userAgent: row.user_agent,
    referrer: row.referrer,
    country: row.country,
    webhookStatus: row.webhook_status,
    createdAt: row.created_at,
  };
}

export interface NewSubmission {
  formId: string;
  userId: string;
  data: SubmissionData;
  isSpam: boolean;
  spamReason: string | null;
  ipHash: string | null;
  userAgent: string | null;
  referrer: string | null;
  country: string | null;
}

/** Stores a submission. Non-spam submissions also bump the form counter and the owner's monthly usage. */
export async function recordSubmission(db: D1Database, input: NewSubmission): Promise<SubmissionRow> {
  const now = Date.now();
  const id = `sub_${randomId(16)}`;
  const insert = db
    .prepare(
      `INSERT INTO submissions (id, form_id, data, is_spam, spam_reason, ip_hash, user_agent, referrer, country, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
    )
    .bind(id, input.formId, JSON.stringify(input.data), input.isSpam ? 1 : 0, input.spamReason, input.ipHash,
      input.userAgent?.slice(0, 300) ?? null, input.referrer?.slice(0, 500) ?? null, input.country, now);
  const statements = [insert];
  if (!input.isSpam) {
    statements.push(
      db.prepare('UPDATE forms SET submission_count = submission_count + 1, last_submission_at = ?2 WHERE id = ?1').bind(input.formId, now),
      db
        .prepare('INSERT INTO usage (user_id, period, count) VALUES (?1, ?2, 1) ON CONFLICT(user_id, period) DO UPDATE SET count = count + 1')
        .bind(input.userId, currentPeriod(now)),
    );
  }
  await db.batch(statements);
  return {
    id, form_id: input.formId, data: JSON.stringify(input.data), is_spam: input.isSpam ? 1 : 0, spam_reason: input.spamReason,
    ip_hash: input.ipHash, user_agent: input.userAgent, referrer: input.referrer, country: input.country, webhook_status: null, created_at: now,
  };
}

export async function getMonthlyUsage(db: D1Database, userId: string, now: number = Date.now()): Promise<number> {
  const row = await db
    .prepare('SELECT count FROM usage WHERE user_id = ?1 AND period = ?2')
    .bind(userId, currentPeriod(now))
    .first<{ count: number }>();
  return row?.count ?? 0;
}

export interface ListOptions {
  spam: boolean;
  limit: number;
  cursor?: string | null;
  query?: string | null;
}

export function encodeCursor(row: Pick<SubmissionRow, 'created_at' | 'id'>): string {
  return `${row.created_at}_${row.id}`;
}

function decodeCursor(cursor: string): { createdAt: number; id: string } | null {
  const sep = cursor.indexOf('_');
  const createdAt = Number(cursor.slice(0, sep));
  const id = cursor.slice(sep + 1);
  return sep > 0 && Number.isFinite(createdAt) && id ? { createdAt, id } : null;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/** Newest-first keyset pagination. */
export async function listSubmissions(
  db: D1Database,
  formId: string,
  options: ListOptions,
): Promise<{ items: SubmissionRow[]; nextCursor: string | null }> {
  const where = ['form_id = ?1', 'is_spam = ?2'];
  const params: (string | number)[] = [formId, options.spam ? 1 : 0];
  const cursor = options.cursor ? decodeCursor(options.cursor) : null;
  if (cursor) {
    params.push(cursor.createdAt, cursor.id);
    where.push(`(created_at < ?${params.length - 1} OR (created_at = ?${params.length - 1} AND id < ?${params.length}))`);
  }
  if (options.query) {
    params.push(`%${escapeLike(options.query)}%`);
    where.push(`data LIKE ?${params.length} ESCAPE '\\'`);
  }
  params.push(options.limit + 1);
  const { results } = await db
    .prepare(`SELECT * FROM submissions WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?${params.length}`)
    .bind(...params)
    .all<SubmissionRow>();
  const items = results.slice(0, options.limit);
  const last = items[items.length - 1];
  return { items, nextCursor: results.length > options.limit && last ? encodeCursor(last) : null };
}

export function getSubmission(db: D1Database, formId: string, id: string): Promise<SubmissionRow | null> {
  return db.prepare('SELECT * FROM submissions WHERE id = ?1 AND form_id = ?2').bind(id, formId).first<SubmissionRow>();
}

function recountStatement(db: D1Database, formId: string): D1PreparedStatement {
  return db
    .prepare('UPDATE forms SET submission_count = (SELECT COUNT(*) FROM submissions WHERE form_id = ?1 AND is_spam = 0) WHERE id = ?1')
    .bind(formId);
}

export async function setSpamFlag(db: D1Database, formId: string, id: string, isSpam: boolean): Promise<boolean> {
  const [update] = await db.batch([
    db
      .prepare('UPDATE submissions SET is_spam = ?3, spam_reason = ?4 WHERE id = ?1 AND form_id = ?2')
      .bind(id, formId, isSpam ? 1 : 0, isSpam ? 'Marked by you' : null),
    recountStatement(db, formId),
  ]);
  return (update?.meta.changes ?? 0) > 0;
}

/** D1 allows at most 100 bound parameters per statement; keep one slot spare for a scoping id. */
const MAX_IDS_PER_STATEMENT = 99;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const placeholderList = (count: number, first: number) => Array.from({ length: count }, (_, i) => `?${i + first}`).join(', ');

export async function deleteSubmissions(db: D1Database, formId: string, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const deletes = chunk(ids, MAX_IDS_PER_STATEMENT).map((part) =>
    db.prepare(`DELETE FROM submissions WHERE form_id = ?1 AND id IN (${placeholderList(part.length, 2)})`).bind(formId, ...part),
  );
  const results = await db.batch([...deletes, recountStatement(db, formId)]);
  return results.slice(0, deletes.length).reduce((sum, r) => sum + (r.meta.changes ?? 0), 0);
}

export async function setWebhookStatus(db: D1Database, id: string, status: string): Promise<void> {
  await db.prepare('UPDATE submissions SET webhook_status = ?2 WHERE id = ?1').bind(id, status.slice(0, 200)).run();
}

/** Streams all rows (oldest first) in pages so exports never load an unbounded result at once. */
export async function* iterateSubmissions(db: D1Database, formId: string, spam: boolean, pageSize = 500): AsyncGenerator<SubmissionRow> {
  let after = { createdAt: -1, id: '' };
  for (;;) {
    const { results } = await db
      .prepare(
        `SELECT * FROM submissions WHERE form_id = ?1 AND is_spam = ?2 AND (created_at > ?3 OR (created_at = ?3 AND id > ?4))
         ORDER BY created_at ASC, id ASC LIMIT ?5`,
      )
      .bind(formId, spam ? 1 : 0, after.createdAt, after.id, pageSize)
      .all<SubmissionRow>();
    for (const row of results) yield row;
    const last = results[results.length - 1];
    if (!last || results.length < pageSize) return;
    after = { createdAt: last.created_at, id: last.id };
  }
}

export interface DailyCount {
  day: string;
  count: number;
  spam: number;
}

export async function dailyCounts(db: D1Database, formIds: string[], days: number, now: number = Date.now()): Promise<DailyCount[]> {
  if (formIds.length === 0) return [];
  const since = now - days * 86_400_000;
  const statements = chunk(formIds, MAX_IDS_PER_STATEMENT).map((part) =>
    db
      .prepare(
        `SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS day,
                SUM(CASE WHEN is_spam = 0 THEN 1 ELSE 0 END) AS count,
                SUM(is_spam) AS spam
         FROM submissions WHERE created_at >= ?1 AND form_id IN (${placeholderList(part.length, 2)})
         GROUP BY day`,
      )
      .bind(since, ...part),
  );
  const byDay = new Map<string, DailyCount>();
  for (const { results } of await db.batch<DailyCount>(statements)) {
    for (const r of results) {
      const prev = byDay.get(r.day);
      byDay.set(r.day, prev ? { day: r.day, count: prev.count + r.count, spam: prev.spam + r.spam } : r);
    }
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export async function recentSubmissionsForUser(db: D1Database, userId: string, limit: number): Promise<(SubmissionRow & { form_name: string })[]> {
  const { results } = await db
    .prepare(
      `SELECT s.*, f.name AS form_name FROM submissions s JOIN forms f ON f.id = s.form_id
       WHERE f.user_id = ?1 AND s.is_spam = 0 ORDER BY s.created_at DESC LIMIT ?2`,
    )
    .bind(userId, limit)
    .all<SubmissionRow & { form_name: string }>();
  return results;
}

/** Per daily run, at most PURGE_CHUNK × PURGE_MAX_CHUNKS rows per plan; any backlog is finished on later runs. */
const PURGE_CHUNK = MAX_IDS_PER_STATEMENT;
const PURGE_MAX_CHUNKS = 50;

/**
 * Removes submissions older than `cutoff` for forms owned by users on `plan`, in bounded chunks, and
 * recounts each touched form's stored total. Returns rows removed.
 */
export async function purgeSubmissionsForPlan(db: D1Database, plan: string, cutoff: number): Promise<number> {
  let removed = 0;
  for (let i = 0; i < PURGE_MAX_CHUNKS; i += 1) {
    const { results } = await db
      .prepare(
        `SELECT s.id, s.form_id FROM submissions s JOIN forms f ON f.id = s.form_id JOIN users u ON u.id = f.user_id
         WHERE u.plan = ?1 AND s.created_at < ?2 LIMIT ?3`,
      )
      .bind(plan, cutoff, PURGE_CHUNK)
      .all<{ id: string; form_id: string }>();
    if (results.length === 0) break;
    const ids = results.map((r) => r.id);
    const formIds = [...new Set(results.map((r) => r.form_id))];
    await db.batch([
      db.prepare(`DELETE FROM submissions WHERE id IN (${placeholderList(ids.length, 1)})`).bind(...ids),
      ...formIds.map((formId) => recountStatement(db, formId)),
    ]);
    removed += ids.length;
    if (results.length < PURGE_CHUNK) break;
  }
  return removed;
}

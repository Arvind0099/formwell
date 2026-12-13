import { randomId, randomToken } from '../lib/crypto';

export interface FormRow {
  id: string;
  user_id: string;
  name: string;
  enabled: number;
  notify_email: number;
  redirect_url: string | null;
  allowed_origins: string;
  webhook_url: string | null;
  webhook_secret: string;
  ai_spam_filter: number;
  turnstile_secret: string | null;
  submission_count: number;
  last_submission_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface FormDTO {
  id: string;
  name: string;
  enabled: boolean;
  notifyEmail: boolean;
  redirectUrl: string | null;
  allowedOrigins: string[];
  webhookUrl: string | null;
  webhookSecret: string;
  aiSpamFilter: boolean;
  turnstileEnabled: boolean;
  submissionCount: number;
  lastSubmissionAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export function toFormDTO(row: FormRow): FormDTO {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled === 1,
    notifyEmail: row.notify_email === 1,
    redirectUrl: row.redirect_url,
    allowedOrigins: row.allowed_origins ? row.allowed_origins.split(',') : [],
    webhookUrl: row.webhook_url,
    webhookSecret: row.webhook_secret,
    aiSpamFilter: row.ai_spam_filter === 1,
    turnstileEnabled: Boolean(row.turnstile_secret),
    submissionCount: row.submission_count,
    lastSubmissionAt: row.last_submission_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function newWebhookSecret(): string {
  return `whsec_${randomToken(24)}`;
}

export async function listForms(db: D1Database, userId: string): Promise<FormRow[]> {
  const { results } = await db.prepare('SELECT * FROM forms WHERE user_id = ?1 ORDER BY created_at DESC').bind(userId).all<FormRow>();
  return results;
}

export async function countForms(db: D1Database, userId: string): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM forms WHERE user_id = ?1').bind(userId).first<{ n: number }>();
  return row?.n ?? 0;
}

export function getFormById(db: D1Database, formId: string): Promise<FormRow | null> {
  return db.prepare('SELECT * FROM forms WHERE id = ?1').bind(formId).first<FormRow>();
}

export function getFormForUser(db: D1Database, userId: string, formId: string): Promise<FormRow | null> {
  return db.prepare('SELECT * FROM forms WHERE id = ?1 AND user_id = ?2').bind(formId, userId).first<FormRow>();
}

export async function createForm(db: D1Database, userId: string, name: string): Promise<FormRow> {
  const now = Date.now();
  const row = await db
    .prepare(
      `INSERT INTO forms (id, user_id, name, webhook_secret, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5) RETURNING *`,
    )
    .bind(randomId(10), userId, name.trim(), newWebhookSecret(), now)
    .first<FormRow>();
  if (!row) throw new Error('Form insert returned no row');
  return row;
}

/** Columns a user may change. Keys map 1:1 to SQL column names, never to user input. */
export interface FormPatch {
  name?: string;
  enabled?: number;
  notify_email?: number;
  redirect_url?: string | null;
  allowed_origins?: string;
  webhook_url?: string | null;
  ai_spam_filter?: number;
  turnstile_secret?: string | null;
  webhook_secret?: string;
}

const PATCHABLE: ReadonlyArray<keyof FormPatch> = [
  'name', 'enabled', 'notify_email', 'redirect_url', 'allowed_origins',
  'webhook_url', 'ai_spam_filter', 'turnstile_secret', 'webhook_secret',
];

export async function updateForm(db: D1Database, formId: string, patch: FormPatch): Promise<FormRow | null> {
  const keys = PATCHABLE.filter((k) => patch[k] !== undefined);
  if (keys.length === 0) return getFormById(db, formId);
  const sets = keys.map((k, i) => `${k} = ?${i + 2}`);
  const values = keys.map((k) => patch[k] ?? null);
  return db
    .prepare(`UPDATE forms SET ${sets.join(', ')}, updated_at = ?${keys.length + 2} WHERE id = ?1 RETURNING *`)
    .bind(formId, ...values, Date.now())
    .first<FormRow>();
}

export async function deleteForm(db: D1Database, formId: string): Promise<void> {
  await db.prepare('DELETE FROM forms WHERE id = ?1').bind(formId).run();
}

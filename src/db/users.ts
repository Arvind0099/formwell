import { hashPassword, randomId } from '../lib/crypto';
import { isPlanId, type PlanId } from '../lib/plans';

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  email_verified_at: number | null;
  plan: PlanId;
  billing_customer_id: string | null;
  billing_subscription_id: string | null;
  billing_status: string | null;
  billing_portal_url: string | null;
  plan_renews_at: number | null;
  billing_event_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  plan: PlanId;
  billing: { status: string | null; portalUrl: string | null; renewsAt: number | null };
  createdAt: number;
}

export function toPublicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    emailVerified: user.email_verified_at !== null,
    plan: isPlanId(user.plan) ? user.plan : 'free',
    billing: { status: user.billing_status, portalUrl: user.billing_portal_url, renewsAt: user.plan_renews_at },
    createdAt: user.created_at,
  };
}

export function findUserByEmail(db: D1Database, email: string): Promise<UserRow | null> {
  return db.prepare('SELECT * FROM users WHERE email = ?1').bind(email.trim().toLowerCase()).first<UserRow>();
}

export function findUserById(db: D1Database, id: string): Promise<UserRow | null> {
  return db.prepare('SELECT * FROM users WHERE id = ?1').bind(id).first<UserRow>();
}

/** Returns null when the email is already registered. */
export async function createUser(
  db: D1Database,
  input: { email: string; name: string; password: string },
): Promise<UserRow | null> {
  const now = Date.now();
  const passwordHash = await hashPassword(input.password);
  return db
    .prepare(
      `INSERT INTO users (id, email, name, password_hash, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT(email) DO NOTHING
       RETURNING *`,
    )
    .bind(`usr_${randomId(16)}`, input.email.trim().toLowerCase(), input.name.trim(), passwordHash, now)
    .first<UserRow>();
}

export async function updateUserName(db: D1Database, id: string, name: string): Promise<void> {
  await db.prepare('UPDATE users SET name = ?2, updated_at = ?3 WHERE id = ?1').bind(id, name.trim(), Date.now()).run();
}

export async function updateUserPassword(db: D1Database, id: string, password: string): Promise<void> {
  const hash = await hashPassword(password);
  await db.prepare('UPDATE users SET password_hash = ?2, updated_at = ?3 WHERE id = ?1').bind(id, hash, Date.now()).run();
}

export async function markEmailVerified(db: D1Database, id: string): Promise<void> {
  const now = Date.now();
  await db
    .prepare('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?2), updated_at = ?2 WHERE id = ?1')
    .bind(id, now)
    .run();
}

export interface BillingUpdate {
  plan: PlanId;
  customerId: string | null;
  subscriptionId: string | null;
  status: string | null;
  portalUrl: string | null;
  renewsAt: number | null;
}

/**
 * Applies a billing event unless a newer one (by provider timestamp) was already applied.
 * Returned as a statement so the caller can batch it with the event's idempotency record.
 */
export function updateBillingStatement(db: D1Database, id: string, billing: BillingUpdate, eventAt: number): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE users SET plan = ?2, billing_customer_id = ?3, billing_subscription_id = ?4, billing_status = ?5,
         billing_portal_url = ?6, plan_renews_at = ?7, updated_at = ?8, billing_event_at = ?9
       WHERE id = ?1 AND (billing_event_at IS NULL OR billing_event_at <= ?9)`,
    )
    .bind(id, billing.plan, billing.customerId, billing.subscriptionId, billing.status, billing.portalUrl, billing.renewsAt, Date.now(), eventAt);
}

export async function deleteUser(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM users WHERE id = ?1').bind(id).run();
}

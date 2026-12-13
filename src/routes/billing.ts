import { Hono } from 'hono';
import { audit } from '../db/audit';
import { findUserByEmail, findUserById, updateBillingStatement, type UserRow } from '../db/users';
import type { AppEnv, Env } from '../env';
import { hmacSha256Hex, sha256Hex, timingSafeEqual } from '../lib/crypto';
import { fail, ok } from '../lib/http';
import { getPlan, PLANS, type PlanId } from '../lib/plans';
import { requireSession } from '../middleware/auth';

/** Statuses that keep paid features on. "cancelled" stays active until the period ends (then "expired"). */
const ACTIVE_STATUSES = new Set(['active', 'on_trial', 'past_due', 'cancelled']);
const SUBSCRIPTION_EVENTS = new Set([
  'subscription_created', 'subscription_updated', 'subscription_cancelled', 'subscription_resumed',
  'subscription_expired', 'subscription_paused', 'subscription_unpaused',
]);

interface LemonSqueezyEvent {
  meta?: { event_name?: string; custom_data?: { user_id?: string } };
  data?: {
    id?: string;
    attributes?: {
      status?: string;
      variant_id?: number | string;
      customer_id?: number | string;
      user_email?: string;
      renews_at?: string | null;
      updated_at?: string | null;
      ends_at?: string | null;
      urls?: { customer_portal?: string };
    };
  };
}

export function checkoutUrl(base: string | undefined, user: Pick<UserRow, 'id' | 'email'>): string | null {
  if (!base) return null;
  try {
    const url = new URL(base);
    url.searchParams.set('checkout[email]', user.email);
    url.searchParams.set('checkout[custom][user_id]', user.id);
    return url.toString();
  } catch {
    return null;
  }
}

export function planForVariant(env: Pick<Env, 'LS_VARIANT_PRO' | 'LS_VARIANT_BUSINESS'>, variantId: unknown): PlanId | null {
  const id = variantId === undefined || variantId === null ? '' : String(variantId);
  if (!id) return null;
  if (env.LS_VARIANT_BUSINESS && id === env.LS_VARIANT_BUSINESS) return 'business';
  if (env.LS_VARIANT_PRO && id === env.LS_VARIANT_PRO) return 'pro';
  return null;
}

function parseDate(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Finds the account an event belongs to. The checkout's `user_id` is only a hint (it travels in an editable
 * URL), so it is trusted only when it can't hijack someone else's live subscription. The email fallback
 * requires a verified address, otherwise anyone could pre-register a buyer's email and receive their plan.
 */
async function resolveUser(db: D1Database, event: LemonSqueezyEvent): Promise<UserRow | null> {
  const email = event.data?.attributes?.user_email?.toLowerCase() ?? null;
  const subscriptionId = event.data?.id ?? null;
  const id = event.meta?.custom_data?.user_id;
  if (id) {
    const user = await findUserById(db, id);
    const safe = user && (user.plan === 'free' || user.billing_subscription_id === subscriptionId || user.email.toLowerCase() === email);
    if (safe) return user;
  }
  if (!email) return null;
  const byEmail = await findUserByEmail(db, email);
  return byEmail?.email_verified_at ? byEmail : null;
}

export const billingRoutes = new Hono<AppEnv>();

billingRoutes.get('/', requireSession, (c) => {
  const user = c.get('user');
  return ok(c, {
    currentPlan: getPlan(user.plan),
    plans: Object.values(PLANS),
    status: user.billing_status,
    renewsAt: user.plan_renews_at,
    portalUrl: user.billing_portal_url,
    checkout: { pro: checkoutUrl(c.env.LS_CHECKOUT_PRO, user), business: checkoutUrl(c.env.LS_CHECKOUT_BUSINESS, user) },
  });
});

export const billingWebhookRoutes = new Hono<AppEnv>();

billingWebhookRoutes.post('/lemonsqueezy', async (c) => {
  const secret = c.env.LEMONSQUEEZY_WEBHOOK_SECRET;
  if (!secret) return fail(c, 503, 'billing_not_configured', 'Billing webhook secret is not set.');
  const raw = await c.req.text();
  const expected = await hmacSha256Hex(secret, raw);
  if (!timingSafeEqual(expected, (c.req.header('x-signature') ?? '').toLowerCase())) {
    return fail(c, 401, 'bad_signature', 'Invalid signature.');
  }
  let event: LemonSqueezyEvent;
  try {
    event = JSON.parse(raw) as LemonSqueezyEvent;
  } catch {
    return fail(c, 400, 'invalid_json', 'Body is not JSON.');
  }
  const name = event.meta?.event_name ?? 'unknown';
  if (!SUBSCRIPTION_EVENTS.has(name)) return ok(c, { ignored: name });

  const db = c.env.DB;
  const eventId = await sha256Hex(raw);
  if (await db.prepare('SELECT id FROM billing_events WHERE id = ?1').bind(eventId).first()) return ok(c, { duplicate: true });

  const user = await resolveUser(db, event);
  if (!user) {
    console.error('billing_user_not_found', { event: name, subscription: event.data?.id });
    return ok(c, { unmatched: true }); // 200 so the provider stops retrying; logged for manual follow-up
  }
  const attrs = event.data?.attributes ?? {};
  const status = attrs.status ?? null;
  const active = status !== null && ACTIVE_STATUSES.has(status);
  const paidPlan = planForVariant(c.env, attrs.variant_id);
  if (active && !paidPlan) {
    // A misconfigured LS_VARIANT_* must never silently downgrade a paying customer. Fail so the provider retries.
    console.error('billing_unknown_variant', { event: name, variant: attrs.variant_id, subscription: event.data?.id });
    return fail(c, 500, 'unknown_variant', 'Subscription variant is not mapped to a plan.');
  }
  const plan: PlanId = active && paidPlan ? paidPlan : 'free';
  const eventAt = parseDate(attrs.updated_at) ?? Date.now();
  // Recording the event and applying it in one batch (a transaction) means a failure leaves nothing marked
  // as processed, so the provider's retry is applied instead of being dropped as a duplicate.
  const [, applied] = await db.batch([
    db.prepare('INSERT INTO billing_events (id, event_name, user_id, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO NOTHING')
      .bind(eventId, name, user.id, Date.now()),
    updateBillingStatement(db, user.id, {
      plan,
      customerId: attrs.customer_id !== undefined ? String(attrs.customer_id) : user.billing_customer_id,
      subscriptionId: event.data?.id ?? user.billing_subscription_id,
      status,
      portalUrl: attrs.urls?.customer_portal ?? user.billing_portal_url,
      renewsAt: parseDate(attrs.renews_at) ?? parseDate(attrs.ends_at),
    }, eventAt),
  ]);
  if (!applied?.meta.changes) return ok(c, { stale: true });
  await audit(db, user.id, 'billing.updated', `${name}: ${status ?? 'unknown'} → ${plan}`);
  return ok(c, { plan });
});

// Regression tests for issues raised in the security and code reviews.
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { runMaintenance } from '../src/index';
import { hmacSha256Hex } from '../src/lib/crypto';
import { parseSubmission } from '../src/lib/parseSubmission';
import { claimDailyRun } from '../src/lib/rateLimit';
import { isPublicHttpsUrl } from '../src/lib/validate';
import { call, createFormFor, json, signup } from './helpers';

async function webhook(payload: unknown) {
  const body = JSON.stringify(payload);
  return call('/webhooks/lemonsqueezy', { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-signature': await hmacSha256Hex('ls_test_secret', body) } });
}

interface EventOptions { userId?: string; email?: string; status?: string; variant?: number; updatedAt?: string; subscription?: string }
function event(name: string, o: EventOptions) {
  return {
    meta: { event_name: name, custom_data: o.userId ? { user_id: o.userId } : {}, nonce: Math.random() },
    data: {
      id: o.subscription ?? 'sub_h1',
      attributes: { status: o.status ?? 'active', variant_id: o.variant ?? 111, customer_id: 7, user_email: o.email, updated_at: o.updatedAt, renews_at: '2027-01-01T00:00:00Z' },
    },
  };
}

const planOf = async (userId: string) => (await env.DB.prepare('SELECT plan FROM users WHERE id = ?1').bind(userId).first<{ plan: string }>())?.plan;

describe('billing webhook hardening', () => {
  it('ignores an event older than the last one applied', async () => {
    const { userId } = await signup();
    await webhook(event('subscription_expired', { userId, status: 'expired', updatedAt: '2026-06-02T00:00:00Z' }));
    const stale = await json(await webhook(event('subscription_updated', { userId, status: 'active', updatedAt: '2026-06-01T00:00:00Z' })));
    expect(stale.data.stale).toBe(true);
    expect(await planOf(userId)).toBe('free');
  });

  it('refuses an active subscription for an unknown variant and lets the retry succeed once configured', async () => {
    const { userId } = await signup();
    const payload = event('subscription_created', { userId, variant: 999 });
    const body = JSON.stringify(payload);
    const sig = await hmacSha256Hex('ls_test_secret', body);
    const send = (overrides = {}) => call('/webhooks/lemonsqueezy', { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-signature': sig }, envOverrides: overrides });
    expect((await send()).status).toBe(500);
    expect(await planOf(userId)).toBe('free');
    // The failed attempt must not be recorded as processed: the provider's retry applies it.
    expect((await json(await send({ LS_VARIANT_PRO: '999' }))).data.plan).toBe('pro');
  });

  it('matches by email only when that email is verified', async () => {
    const unverified = await signup();
    expect((await json(await webhook(event('subscription_created', { email: unverified.email })))).data.unmatched).toBe(true);
    expect(await planOf(unverified.userId)).toBe('free');

    const verified = await signup({ verified: true });
    expect((await json(await webhook(event('subscription_created', { email: verified.email, subscription: 'sub_v' })))).data.plan).toBe('pro');
  });

  it('will not let a stranger take over an existing subscriber via user_id', async () => {
    const { userId } = await signup();
    await webhook(event('subscription_created', { userId, subscription: 'sub_owner' }));
    const hijack = await json(await webhook(event('subscription_created', { userId, subscription: 'sub_stranger', email: 'stranger@example.com', variant: 222 })));
    expect(hijack.data.unmatched).toBe(true);
    const row = await env.DB.prepare('SELECT plan, billing_subscription_id AS sub FROM users WHERE id = ?1').bind(userId).first<{ plan: string; sub: string }>();
    expect(row).toEqual({ plan: 'pro', sub: 'sub_owner' });
  });
});

describe('ingest hardening', () => {
  it('blocks a flooding IP without draining the form-wide bucket', async () => {
    const { cookie } = await signup();
    const form = await createFormFor(cookie);
    for (let i = 0; i < 15; i += 1) await call(`/f/${form.id}`, { json: { message: `hi ${i}` }, ip: '198.51.100.9' });
    const bucket = await env.DB.prepare('SELECT SUM(count) AS count FROM rate_limits WHERE key LIKE ?1').bind(`ingest-form:${form.id}:%`).first<{ count: number }>();
    expect(bucket?.count).toBe(10);
    expect((await call(`/f/${form.id}`, { json: { message: 'real visitor' } })).status).toBe(200);
  });

  it('refuses over-quota posts before running spam checks', async () => {
    const { cookie, userId } = await signup();
    const form = await createFormFor(cookie);
    const period = new Date().toISOString().slice(0, 7);
    await env.DB.prepare('INSERT INTO usage (user_id, period, count) VALUES (?1, ?2, 100)').bind(userId, period).run();
    const res = await call(`/f/${form.id}`, { json: { message: 'buy cheap pills http://x.example http://y.example http://z.example' } });
    expect((await json(res)).error?.code).toBe('quota_exceeded');
    const stored = await env.DB.prepare('SELECT COUNT(*) AS n FROM submissions WHERE form_id = ?1').bind(form.id).first<{ n: number }>();
    expect(stored?.n).toBe(0);
  });
});

describe('parser and URL edge cases', () => {
  const post = (body: unknown) => new Request('https://x.test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('treats prototype-looking names as ordinary fields', async () => {
    const { fields } = await parseSubmission(post({ constructor: 'a', toString: 'b', message: 'c' }));
    expect(JSON.parse(JSON.stringify(fields))).toEqual({ constructor: 'a', toString: 'b', message: 'c' });
  });

  it('rejects oversized bodies even without a content-length header', async () => {
    const big = 'x'.repeat(70 * 1024);
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(`{"m":"${big}"}`)); c.close(); } });
    const request = new Request('https://x.test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: stream, duplex: 'half' } as RequestInit);
    await expect(parseSubmission(request)).rejects.toMatchObject({ code: 'too_large' });
  });

  it('rejects trailing-dot local hosts for webhooks', () => {
    expect(isPublicHttpsUrl('https://localhost./hook')).toBe(false);
    expect(isPublicHttpsUrl('https://metadata.internal./x')).toBe(false);
  });
});

describe('D1 parameter limits', () => {
  it('bulk-deletes more than 99 submissions in one request', async () => {
    const { cookie } = await signup();
    const form = await createFormFor(cookie);
    const ids = Array.from({ length: 150 }, (_, i) => `sub_bulk_${form.id}_${i}`);
    await env.DB.batch(ids.map((id, i) =>
      env.DB.prepare("INSERT INTO submissions (id, form_id, data, is_spam, created_at) VALUES (?1, ?2, '{}', 0, ?3)").bind(id, form.id, i + 1)));
    const res = await call(`/api/forms/${form.id}/submissions/delete`, { json: { ids }, cookie });
    expect((await json(res)).data.deleted).toBe(150);
    const row = await env.DB.prepare('SELECT submission_count AS n FROM forms WHERE id = ?1').bind(form.id).first<{ n: number }>();
    expect(row?.n).toBe(0);
  });
});

describe('maintenance hardening', () => {
  it('recounts stored submissions after a retention purge', async () => {
    const { cookie } = await signup();
    const form = await createFormFor(cookie);
    await call(`/f/${form.id}`, { json: { message: 'old one' } });
    await call(`/f/${form.id}`, { json: { message: 'new one' } });
    await env.DB.prepare("UPDATE submissions SET created_at = 1 WHERE form_id = ?1 AND data LIKE '%old one%'").bind(form.id).run();
    await runMaintenance(env);
    const row = await env.DB.prepare('SELECT submission_count AS n FROM forms WHERE id = ?1').bind(form.id).first<{ n: number }>();
    expect(row?.n).toBe(1);
  });
});

describe('domain lock and ports', () => {
  it('matches allowed domains by hostname, ignoring the port', async () => {
    const { cookie } = await signup();
    const form = await createFormFor(cookie);
    await call(`/api/forms/${form.id}`, { method: 'PATCH', json: { allowedOrigins: 'localhost, example.com:8443' }, cookie });
    const post = (origin: string) => call(`/f/${form.id}`, { json: { message: 'hi' }, headers: { origin } });
    expect((await post('http://localhost:4000')).status).toBe(200);
    expect((await post('https://example.com')).status).toBe(200);
    expect((await post('https://evil.test')).status).toBe(403);
  });
});

describe('daily maintenance without cron', () => {
  it('lets exactly one caller claim each UTC day', async () => {
    const day = Date.UTC(2031, 0, 5, 9);
    const claims = await Promise.all([claimDailyRun(env.DB, 'maint-test', day), claimDailyRun(env.DB, 'maint-test', day + 1000)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await claimDailyRun(env.DB, 'maint-test', day + 3_600_000)).toBe(false);
    expect(await claimDailyRun(env.DB, 'maint-test', day + 86_400_000)).toBe(true);
  });
});

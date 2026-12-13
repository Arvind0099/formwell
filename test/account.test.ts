import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { app, runMaintenance } from '../src/index';
import { hmacSha256Hex } from '../src/lib/crypto';
import { call, createFormFor, json, PASSWORD, signup } from './helpers';

describe('account', () => {
  it('updates the profile and changes the password, revoking other sessions', async () => {
    const { cookie, email } = await signup();
    const other = await call('/api/auth/login', { json: { email, password: PASSWORD } });
    const otherCookie = (other.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect((await json(await call('/api/account', { method: 'PATCH', cookie, json: { name: 'Neha' } }))).data.name).toBe('Neha');
    expect((await call('/api/account/password', { cookie, json: { currentPassword: 'wrong-one', newPassword: 'new-password-123' } })).status).toBe(403);
    expect((await call('/api/account/password', { cookie, json: { currentPassword: PASSWORD, newPassword: 'new-password-123' } })).status).toBe(200);
    expect((await call('/api/auth/me', { cookie })).status).toBe(200);
    expect((await call('/api/auth/me', { cookie: otherCookie })).status).toBe(401);
  });

  it('signs out everywhere and records an audit log', async () => {
    const { cookie } = await signup();
    await createFormFor(cookie);
    expect((await call('/api/account/sign-out-everywhere', { cookie, json: {} })).status).toBe(200);
    const log = await json(await call('/api/account/audit', { cookie }));
    expect(log.data.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(['account.created', 'form.created', 'sessions.revoked']));
  });

  it('exports all account data and deletes the account with password confirmation', async () => {
    const { cookie } = await signup();
    const form = await createFormFor(cookie);
    await call(`/f/${form.id}`, { json: { message: 'keep me' } });
    const exported = await (await call('/api/account/export', { cookie })).json<{ forms: { form: Record<string, unknown>; submissions: unknown[] }[] }>();
    expect(exported.forms[0]!.submissions).toHaveLength(1);
    expect(exported.forms[0]!.form).not.toHaveProperty('webhookSecret');
    expect((await call('/api/account', { method: 'DELETE', cookie, json: { password: 'wrong' } })).status).toBe(403);
    expect((await call('/api/account', { method: 'DELETE', cookie, json: { password: PASSWORD } })).status).toBe(200);
    expect((await call('/api/auth/me', { cookie })).status).toBe(401);
    expect((await call(`/f/${form.id}`, { json: { m: 'x' } })).status).toBe(404);
  });

  it('gates API keys to Business and serves the read-only REST API', async () => {
    const free = await signup();
    expect((await call('/api/account/api-keys', { cookie: free.cookie, json: { name: 'CI' } })).status).toBe(402);

    const biz = await signup({ plan: 'business' });
    const form = await createFormFor(biz.cookie);
    await call(`/f/${form.id}`, { json: { message: 'via api' } });
    const created = await json(await call('/api/account/api-keys', { cookie: biz.cookie, json: { name: 'Zapier' } }));
    const key = created.data.key as string;
    expect(key).toMatch(/^fw_live_/);
    const keys = await json(await call('/api/account/api-keys', { cookie: biz.cookie }));
    expect(JSON.stringify(keys.data)).not.toContain(key);

    const auth = { authorization: `Bearer ${key}` };
    const forms = await json(await call('/api/v1/forms', { headers: auth }));
    expect(forms.data[0]).not.toHaveProperty('webhookSecret');
    const subs = await json(await call(`/api/v1/forms/${form.id}/submissions`, { headers: auth }));
    expect(subs.data.items[0].data.message).toBe('via api');
    expect((await call('/api/v1/forms', { headers: { authorization: 'Bearer fw_live_nope' } })).status).toBe(401);

    await env.DB.prepare("UPDATE users SET plan = 'free' WHERE id = ?1").bind(biz.userId).run();
    expect((await call('/api/v1/forms', { headers: auth })).status).toBe(403);

    expect((await call(`/api/account/api-keys/${created.data.apiKey.id}`, { method: 'DELETE', cookie: biz.cookie, json: {} })).status).toBe(200);
    expect((await call(`/api/account/api-keys/${created.data.apiKey.id}`, { method: 'DELETE', cookie: biz.cookie, json: {} })).status).toBe(404);
  });

  it('returns an overview with usage, totals and recent submissions', async () => {
    const { cookie } = await signup();
    const form = await createFormFor(cookie);
    await call(`/f/${form.id}`, { json: { message: 'one' } });
    const overview = await json(await call('/api/overview', { cookie }));
    expect(overview.data.totals).toEqual({ forms: 1, activeForms: 1, submissions: 1 });
    expect(overview.data.recent[0].formName).toBe('Contact');
    expect(overview.data.series.points[0].count).toBe(1);
    expect(overview.data.emailEnabled).toBe(false);
  });
});

describe('billing', () => {
  async function webhook(payload: unknown, secret = 'ls_test_secret') {
    const body = JSON.stringify(payload);
    return call('/webhooks/lemonsqueezy', { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-signature': await hmacSha256Hex(secret, body) } });
  }

  const event = (name: string, userId: string, status: string, variant: number, nonce = Math.random()) => ({
    meta: { event_name: name, custom_data: { user_id: userId }, nonce },
    data: { id: 'sub_123', attributes: { status, variant_id: variant, customer_id: 9, renews_at: '2027-01-01T00:00:00Z', urls: { customer_portal: 'https://portal.example/x' } } },
  });

  it('builds checkout links that carry the user id', async () => {
    const { cookie, userId } = await signup();
    const billing = await json(await call('/api/billing', { cookie }));
    expect(billing.data.currentPlan.id).toBe('free');
    expect(billing.data.checkout.business).toBeNull();
    const url = new URL(billing.data.checkout.pro);
    expect(url.searchParams.get('checkout[custom][user_id]')).toBe(userId);
  });

  it('upgrades, keeps cancelled plans until expiry, then downgrades', async () => {
    const { cookie, userId } = await signup();
    expect((await webhook(event('subscription_created', userId, 'active', 111), 'wrong')).status).toBe(401);

    const created = event('subscription_created', userId, 'active', 222);
    expect((await json(await webhook(created))).data.plan).toBe('business');
    expect((await json(await webhook(created))).data.duplicate).toBe(true);
    let me = await json(await call('/api/auth/me', { cookie }));
    expect(me.data.user.plan).toBe('business');
    expect(me.data.user.billing.portalUrl).toBe('https://portal.example/x');

    await webhook(event('subscription_cancelled', userId, 'cancelled', 222));
    expect((await json(await call('/api/auth/me', { cookie }))).data.user.plan).toBe('business');
    await webhook(event('subscription_expired', userId, 'expired', 222));
    me = await json(await call('/api/auth/me', { cookie }));
    expect(me.data.user.plan).toBe('free');
  });

  it('ignores unrelated events and tolerates unknown users', async () => {
    expect((await json(await webhook({ meta: { event_name: 'order_created' } }))).data.ignored).toBe('order_created');
    expect((await json(await webhook(event('subscription_created', 'usr_missing', 'active', 111)))).data.unmatched).toBe(true);
  });
});

describe('maintenance and static fallback', () => {
  it('purges expired rows and submissions past the plan retention window', async () => {
    const { cookie, userId } = await signup();
    const form = await createFormFor(cookie);
    await call(`/f/${form.id}`, { json: { message: 'old' } });
    await env.DB.prepare('UPDATE submissions SET created_at = 1 WHERE form_id = ?1').bind(form.id).run();
    await env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?1, ?2, 1, 1)').bind('expired-session', userId).run();
    const purged = await runMaintenance(env);
    expect(purged.free).toBeGreaterThanOrEqual(1);
    expect(await env.DB.prepare("SELECT id FROM sessions WHERE id = 'expired-session'").first()).toBeNull();
  });

  it('serves static assets for non-API paths and JSON 404s without assets', async () => {
    const assets = { fetch: async () => new Response('<h1>landing</h1>', { headers: { 'content-type': 'text/html' } }) } as unknown as Fetcher;
    expect(await (await call('/pricing', { envOverrides: { ASSETS: assets } })).text()).toBe('<h1>landing</h1>');
    expect((await call('/pricing')).status).toBe(404);
    expect(app).toBeDefined();
  });
});

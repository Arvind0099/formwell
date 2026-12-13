import { describe, expect, it } from 'vitest';
import { call, createFormFor, json, signup } from './helpers';

describe('forms API', () => {
  it('creates, lists, reads, updates and deletes forms', async () => {
    const { cookie } = await signup();
    const form = await createFormFor(cookie, 'Contact us');
    expect(form.id).toMatch(/^[0-9A-Za-z]{10}$/);
    expect(form.endpoint).toBe(`https://formwell.test/f/${form.id}`);
    expect(form.webhookSecret).toMatch(/^whsec_/);

    const list = await json(await call('/api/forms', { cookie }));
    expect(list.data).toHaveLength(1);

    const patched = await call(`/api/forms/${form.id}`, {
      method: 'PATCH', cookie,
      json: { name: 'Renamed', enabled: false, redirectUrl: 'https://mysite.com/thanks', allowedOrigins: 'mysite.com, *.mysite.com', notifyEmail: false },
    });
    expect(patched.status).toBe(200);
    expect((await json(patched)).data).toMatchObject({
      name: 'Renamed', enabled: false, notifyEmail: false, redirectUrl: 'https://mysite.com/thanks', allowedOrigins: ['mysite.com', '*.mysite.com'],
    });

    const cleared = await json(await call(`/api/forms/${form.id}`, { method: 'PATCH', cookie, json: { redirectUrl: '' } }));
    expect(cleared.data.redirectUrl).toBeNull();

    expect((await call(`/api/forms/${form.id}`, { method: 'DELETE', cookie, json: {} })).status).toBe(200);
    expect((await call(`/api/forms/${form.id}`, { cookie })).status).toBe(404);
  });

  it('validates input and rejects unknown fields', async () => {
    const { cookie } = await signup();
    const form = await createFormFor(cookie);
    expect((await call('/api/forms', { cookie, json: { name: '' } })).status).toBe(400);
    expect((await call(`/api/forms/${form.id}`, { method: 'PATCH', cookie, json: { redirectUrl: 'javascript:alert(1)' } })).status).toBe(400);
    expect((await call(`/api/forms/${form.id}`, { method: 'PATCH', cookie, json: { userId: 'someone-else' } })).status).toBe(400);
  });

  it('keeps forms private to their owner', async () => {
    const alice = await signup();
    const bob = await signup();
    const form = await createFormFor(alice.cookie);
    expect((await call(`/api/forms/${form.id}`, { cookie: bob.cookie })).status).toBe(404);
    expect((await call(`/api/forms/${form.id}`, { method: 'PATCH', cookie: bob.cookie, json: { name: 'pwned' } })).status).toBe(404);
    expect((await call(`/api/forms/${form.id}`, { method: 'DELETE', cookie: bob.cookie, json: {} })).status).toBe(404);
    expect((await call(`/api/forms/${form.id}/submissions`, { cookie: bob.cookie })).status).toBe(404);
  });

  it('enforces plan limits: free has 3 forms and no webhooks or AI filter', async () => {
    const { cookie } = await signup();
    for (let i = 0; i < 3; i++) await createFormFor(cookie, `F${i}`);
    const fourth = await call('/api/forms', { cookie, json: { name: 'F4' } });
    expect(fourth.status).toBe(402);
    expect((await json(fourth)).error?.code).toBe('upgrade_required');
    const list = await json(await call('/api/forms', { cookie }));
    const id = list.data[0].id;
    expect((await call(`/api/forms/${id}`, { method: 'PATCH', cookie, json: { webhookUrl: 'https://hooks.example.com/x' } })).status).toBe(402);
    expect((await call(`/api/forms/${id}`, { method: 'PATCH', cookie, json: { aiSpamFilter: true } })).status).toBe(402);
    expect((await call(`/api/forms/${id}/test-webhook`, { cookie, json: {} })).status).toBe(402);
  });

  it('lets Pro users configure webhooks, AI filtering, Turnstile and rotate secrets', async () => {
    const { cookie } = await signup({ plan: 'pro' });
    for (let i = 0; i < 4; i++) await createFormFor(cookie, `F${i}`);
    const form = await createFormFor(cookie, 'Pro form');
    expect((await call(`/api/forms/${form.id}`, { method: 'PATCH', cookie, json: { webhookUrl: 'https://localhost/hook' } })).status).toBe(400);
    const res = await json(await call(`/api/forms/${form.id}`, {
      method: 'PATCH', cookie, json: { webhookUrl: 'https://hooks.example.com/x', aiSpamFilter: true, turnstileSecret: '0x4AAA-secret' },
    }));
    expect(res.data).toMatchObject({ webhookUrl: 'https://hooks.example.com/x', aiSpamFilter: true, turnstileEnabled: true });
    expect(JSON.stringify(res.data)).not.toContain('0x4AAA-secret');
    const rotated = await json(await call(`/api/forms/${form.id}/rotate-secret`, { cookie, json: {} }));
    expect(rotated.data.webhookSecret).not.toBe(form.webhookSecret);
  });

  it('sends a signed test webhook and reports the result', async () => {
    const { cookie } = await signup({ plan: 'pro' });
    const form = await createFormFor(cookie);
    expect((await call(`/api/forms/${form.id}/test-webhook`, { cookie, json: {} })).status).toBe(400);
    await call(`/api/forms/${form.id}`, { method: 'PATCH', cookie, json: { webhookUrl: 'https://hooks.example.com/x' } });
    const original = globalThis.fetch;
    let signature = '';
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      signature = (init?.headers as Record<string, string>)['X-Formwell-Signature'] ?? '';
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    try {
      const result = await json(await call(`/api/forms/${form.id}/test-webhook`, { cookie, json: {} }));
      expect(result.data).toMatchObject({ ok: true, status: 200, summary: 'delivered (200)' });
      expect(signature).toMatch(/^t=\d+,v1=/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('returns stats series for a form', async () => {
    const { cookie } = await signup();
    const form = await createFormFor(cookie);
    const stats = await json(await call(`/api/forms/${form.id}/stats?days=500`, { cookie }));
    expect(stats.data).toEqual({ days: 90, series: [] });
  });
});

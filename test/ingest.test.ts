import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { currentPeriod } from '../src/lib/plans';
import { call, createFormFor, json, signup, urlencoded } from './helpers';

async function setup(plan: 'free' | 'pro' | 'business' = 'free') {
  const user = await signup({ plan, verified: true });
  const form = await createFormFor(user.cookie);
  return { ...user, form };
}

const listSubs = async (cookie: string, formId: string, query = '') => json(await call(`/api/forms/${formId}/submissions${query}`, { cookie }));

describe('public form endpoint', () => {
  it('accepts an HTML form post and redirects to the hosted thank-you page', async () => {
    const { cookie, form } = await setup();
    const res = await call(`/f/${form.id}`, urlencoded({ email: 'v@x.co', message: 'Hello there' }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`https://formwell.test/thanks?form=${form.id}`);
    const subs = await listSubs(cookie, form.id);
    expect(subs.data.items[0].data).toEqual({ email: 'v@x.co', message: 'Hello there' });
    const me = await json(await call('/api/auth/me', { cookie }));
    expect(me.data.usage.used).toBe(1);
  });

  it('answers JSON clients with CORS headers', async () => {
    const { form } = await setup();
    const res = await call(`/f/${form.id}`, { json: { message: 'hi' }, headers: { origin: 'https://site.example' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://site.example');
    expect((await json(res)).data.id).toMatch(/^sub_/);
    const preflight = await call(`/f/${form.id}`, { method: 'OPTIONS', headers: { origin: 'https://site.example' } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
    expect((await call(`/f/${form.id}`)).status).toBe(200); // GET shows a help page
  });

  it('honours _next only for the posting site, never as an open redirect', async () => {
    const { form } = await setup();
    const own = await call(`/f/${form.id}`, urlencoded({ m: 'x', _next: 'https://site.example/done' }, { origin: 'https://site.example' }));
    expect(own.headers.get('location')).toBe('https://site.example/done');
    const evil = await call(`/f/${form.id}`, urlencoded({ m: 'x', _next: 'https://evil.example/phish' }, { origin: 'https://site.example' }));
    expect(evil.headers.get('location')).toContain('/thanks?');
  });

  it('uses the configured redirect URL and allowed-domain list', async () => {
    const { cookie, form } = await setup();
    await call(`/api/forms/${form.id}`, { method: 'PATCH', cookie, json: { redirectUrl: 'https://site.example/thanks', allowedOrigins: '*.site.example' } });
    const ok = await call(`/f/${form.id}`, urlencoded({ m: 'x' }, { referer: 'https://www.site.example/contact' }));
    expect(ok.headers.get('location')).toBe('https://site.example/thanks');
    const blocked = await call(`/f/${form.id}`, urlencoded({ m: 'x' }, { origin: 'https://other.example' }));
    expect(blocked.status).toBe(403);
    expect(await blocked.text()).toContain('only accepts submissions from its own website');
    expect((await call(`/f/${form.id}`, urlencoded({ m: 'x' }))).status).toBe(403); // no origin at all
  });

  it('silently drops honeypot bots and stores obvious spam in the spam folder', async () => {
    const { cookie, form } = await setup();
    const bot = await call(`/f/${form.id}`, { json: { message: 'hi', _gotcha: 'gotcha' } });
    expect(bot.status).toBe(200);
    expect((await json(bot)).data.id).toBeNull();
    await call(`/f/${form.id}`, { json: { message: 'Dear website owner, cheap SEO services and backlinks!' } });
    expect((await listSubs(cookie, form.id)).data.items).toHaveLength(0);
    const spam = await listSubs(cookie, form.id, '?spam=1');
    expect(spam.data.items).toHaveLength(1);
    expect(spam.data.items[0].spamReason).toBe('Matched spam phrases');
  });

  it('uses the AI filter only on plans that include it', async () => {
    const { cookie, form } = await setup('pro');
    await call(`/api/forms/${form.id}`, { method: 'PATCH', cookie, json: { aiSpamFilter: true } });
    const ai = { run: async () => ({ response: 'SPAM' }) } as unknown as Ai;
    await call(`/f/${form.id}`, { json: { message: 'totally normal' }, envOverrides: { AI: ai } });
    expect((await listSubs(cookie, form.id, '?spam=1')).data.items[0].spamReason).toBe('AI filter');
  });

  it('rejects disabled or unknown forms and bad bodies', async () => {
    const { cookie, form } = await setup();
    expect((await call('/f/doesnotexist', { json: { a: 'b' } })).status).toBe(404);
    expect((await call(`/f/${form.id}`, { json: {} })).status).toBe(400);
    const html = await call(`/f/${form.id}`, { method: 'POST', body: 'x', headers: { 'content-type': 'text/plain' } });
    expect(html.status).toBe(415);
    expect(html.headers.get('content-type')).toContain('text/html');
    await call(`/api/forms/${form.id}`, { method: 'PATCH', cookie, json: { enabled: false } });
    expect((await call(`/f/${form.id}`, { json: { a: 'b' } })).status).toBe(404);
  });

  it('stops accepting once the monthly quota is used', async () => {
    const { userId, form } = await setup();
    await env.DB.prepare('INSERT INTO usage (user_id, period, count) VALUES (?1, ?2, 100)').bind(userId, currentPeriod()).run();
    const res = await call(`/f/${form.id}`, { json: { message: 'over the limit' } });
    expect(res.status).toBe(429);
    expect((await json(res)).error?.code).toBe('quota_exceeded');
  });

  it('rate-limits a single visitor', async () => {
    const { form } = await setup();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await call(`/f/${form.id}`, { json: { n: String(i) }, ip: '198.51.100.7' })).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(10);
    expect(statuses[10]).toBe(429);
  });

  it('requires a valid Turnstile token when the form has a secret', async () => {
    const { cookie, form } = await setup();
    await call(`/api/forms/${form.id}`, { method: 'PATCH', cookie, json: { turnstileSecret: 'secret' } });
    const original = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ success: false })) as typeof fetch;
    try {
      expect((await call(`/f/${form.id}`, { json: { m: 'x', 'cf-turnstile-response': 'bad' } })).status).toBe(403);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('emails the verified owner and fires the webhook after a submission', async () => {
    const { cookie, form } = await setup('pro');
    await call(`/api/forms/${form.id}`, { method: 'PATCH', cookie, json: { webhookUrl: 'https://hooks.example.com/in' } });
    const original = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    try {
      await call(`/f/${form.id}`, { json: { email: 'v@x.co', message: 'hi' }, envOverrides: { RESEND_API_KEY: 're_x', EMAIL_FROM: 'A <a@b.co>' } });
    } finally {
      globalThis.fetch = original;
    }
    expect(urls).toEqual(expect.arrayContaining(['https://api.resend.com/emails', 'https://hooks.example.com/in']));
    const subs = await listSubs(cookie, form.id);
    expect(subs.data.items[0].webhookStatus).toBe('delivered (200)');
  });
});

describe('submission management', () => {
  it('paginates, searches, flags, deletes and exports submissions', async () => {
    const { cookie, form } = await setup();
    for (let i = 0; i < 5; i++) await call(`/f/${form.id}`, { json: { name: `Person ${i}`, note: i === 2 ? 'needle_100%' : 'hay' } });

    const page1 = await listSubs(cookie, form.id, '?limit=2');
    expect(page1.data.items).toHaveLength(2);
    const page2 = await listSubs(cookie, form.id, `?limit=2&cursor=${page1.data.nextCursor}`);
    const page3 = await listSubs(cookie, form.id, `?limit=2&cursor=${page2.data.nextCursor}`);
    expect(page3.data.items).toHaveLength(1);
    expect(page3.data.nextCursor).toBeNull();
    const ids = [...page1.data.items, ...page2.data.items, ...page3.data.items].map((s: { id: string }) => s.id);
    expect(new Set(ids).size).toBe(5);

    const found = await listSubs(cookie, form.id, `?q=${encodeURIComponent('needle_100%')}`);
    expect(found.data.items).toHaveLength(1);
    expect((await listSubs(cookie, form.id, '?q=%25')).data.items).toHaveLength(1); // literal % only

    const target = found.data.items[0].id as string;
    expect((await call(`/api/forms/${form.id}/submissions/${target}`, { cookie })).status).toBe(200);
    expect((await call(`/api/forms/${form.id}/submissions/${target}`, { method: 'PATCH', cookie, json: { isSpam: true } })).status).toBe(200);
    expect((await listSubs(cookie, form.id, '?spam=1')).data.items).toHaveLength(1);
    const forms = await json(await call('/api/forms', { cookie }));
    expect(forms.data[0].submissionCount).toBe(4);

    const csv = await call(`/api/forms/${form.id}/export?format=csv`, { cookie });
    expect(csv.headers.get('content-disposition')).toMatch(/attachment; filename="contact-\d{4}-\d{2}-\d{2}\.csv"/);
    const bytes = new Uint8Array(await csv.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // UTF-8 BOM for Excel
    const text = new TextDecoder().decode(bytes); // decoder drops the BOM
    expect(text.split('\r\n')[0]).toBe('name,note,submitted_at,id');
    expect(text.trim().split('\r\n')).toHaveLength(5);

    const exported = await (await call(`/api/forms/${form.id}/export?format=json&spam=1`, { cookie })).json<{ submissions: unknown[] }>();
    expect(exported.submissions).toHaveLength(1);

    const del = await json(await call(`/api/forms/${form.id}/submissions/delete`, { cookie, json: { ids: ids.slice(0, 2) } }));
    expect(del.data.deleted).toBe(2);
    expect((await call(`/api/forms/${form.id}/submissions/missing`, { cookie })).status).toBe(404);
    expect((await call(`/api/forms/${form.id}/submissions/missing`, { method: 'PATCH', cookie, json: { isSpam: false } })).status).toBe(404);
  });
});

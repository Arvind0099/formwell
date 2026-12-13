import { describe, expect, it, vi } from 'vitest';
import { hashPassword, hmacSha256Hex, randomId, randomToken, sha256Hex, timingSafeEqual, verifyPassword, b64urlToBytes, bytesToB64url } from '../src/lib/crypto';
import { csvCell, toCsv } from '../src/lib/csv';
import { emailConfigured, sendEmail, submissionMessage, verifyEmailMessage, resetPasswordMessage } from '../src/lib/email';
import { escapeHtml, hashIp } from '../src/lib/http';
import { currentPeriod, getPlan, isPlanId } from '../src/lib/plans';
import { aiVerdict, classify, heuristicVerdict } from '../src/lib/spam';
import { verifyTurnstile } from '../src/lib/turnstile';
import { allowedOriginsSchema, hostMatches, isPublicHttpsUrl, webhookUrlSchema } from '../src/lib/validate';
import { deliverWebhook, describeDelivery, signWebhook } from '../src/lib/webhook';

const noSleep = () => Promise.resolve();
const fakeAi = (run: (model: string, input: unknown) => Promise<unknown>) => ({ run }) as unknown as Ai;

describe('crypto', () => {
  it('hashes and verifies passwords, rejecting wrong ones and malformed hashes', async () => {
    const hash = await hashPassword('s3cret-password');
    expect(hash).toMatch(/^pbkdf2-sha256\$100000\$/);
    expect(await verifyPassword('s3cret-password', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
    expect(await verifyPassword('x', 'md5$abc')).toBe(false);
    expect(await verifyPassword('x', 'pbkdf2-sha256$9999999$a$b')).toBe(false);
  });

  it('creates unique base62 ids and url-safe tokens', () => {
    const ids = new Set(Array.from({ length: 200 }, () => randomId(10)));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[0-9a-zA-Z]{10}$/);
    expect(randomToken(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('round-trips base64url and compares in constant time', () => {
    const bytes = new Uint8Array([0, 255, 128, 7, 62, 63]);
    expect([...b64urlToBytes(bytesToB64url(bytes))]).toEqual([...bytes]);
    expect(timingSafeEqual('abc', 'abc')).toBe(true);
    expect(timingSafeEqual('abc', 'abd')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
  });

  it('produces known SHA-256 and HMAC digests', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await hmacSha256Hex('key', 'The quick brown fox jumps over the lazy dog')).toBe('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
  });

  it('hashes IPs with a salt and returns null for missing IPs', async () => {
    expect(await hashIp('salt', '')).toBeNull();
    const a = await hashIp('salt', '1.2.3.4');
    expect(a).toHaveLength(32);
    expect(a).not.toBe(await hashIp('other', '1.2.3.4'));
  });
});

describe('plans', () => {
  it('falls back to free for unknown ids and formats the period in UTC', () => {
    expect(getPlan('nope').id).toBe('free');
    expect(getPlan('business').apiAccess).toBe(true);
    expect(isPlanId('pro')).toBe(true);
    expect(isPlanId('gold')).toBe(false);
    expect(currentPeriod(Date.UTC(2026, 0, 31, 23, 59))).toBe('2026-01');
  });
});

describe('csv', () => {
  it('quotes special characters and neutralises formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('@cmd')).toBe("'@cmd");
  });

  it('builds a header from the union of fields', () => {
    const csv = toCsv([
      { id: 's1', formId: 'f', data: { name: 'A' }, isSpam: false, spamReason: null, userAgent: null, referrer: null, country: null, webhookStatus: null, createdAt: 0 },
      { id: 's2', formId: 'f', data: { email: 'b@x.io' }, isSpam: false, spamReason: null, userAgent: null, referrer: null, country: null, webhookStatus: null, createdAt: 0 },
    ]);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('name,email,submitted_at,id');
    expect(lines[2]).toBe(',b@x.io,1970-01-01T00:00:00.000Z,s2');
  });
});

describe('spam heuristics', () => {
  it('passes normal messages', () => {
    expect(heuristicVerdict({ name: 'Priya', message: 'Can you quote for a 3-page site? https://mysite.in' }).spam).toBe(false);
  });

  it('flags link floods, link markup and spam phrases', () => {
    const links = Array.from({ length: 6 }, (_, i) => `https://x${i}.com`).join(' ');
    expect(heuristicVerdict({ message: links })).toEqual({ spam: true, reason: 'Contains 6 links' });
    expect(heuristicVerdict({ message: '[url=http://x.com]hi[/url]' }).spam).toBe(true);
    expect(heuristicVerdict({ message: 'Dear website owner, we sell SEO services and backlinks' }).spam).toBe(true);
  });
});

describe('AI spam filter', () => {
  it('maps model answers and falls back to null on unclear, failing or slow models', async () => {
    expect(await aiVerdict(undefined, { m: 'x' })).toBeNull();
    expect(await aiVerdict(fakeAi(async () => ({ response: 'SPAM' })), { m: 'x' })).toEqual({ spam: true, reason: 'AI filter' });
    expect(await aiVerdict(fakeAi(async () => ({ response: 'HAM' })), { m: 'x' })).toEqual({ spam: false, reason: null });
    expect(await aiVerdict(fakeAi(async () => ({ response: 'maybe?' })), { m: 'x' })).toBeNull();
    expect(await aiVerdict(fakeAi(async () => ({ response: 42 })), { m: 'x' })).toBeNull();
    expect(await aiVerdict(fakeAi(async () => { throw new Error('down'); }), { m: 'x' })).toBeNull();
    expect(await aiVerdict(fakeAi(() => new Promise(() => {})), { m: 'x' }, 10)).toBeNull();
  });

  it('only calls the model when enabled and rules found nothing', async () => {
    const run = vi.fn(async () => ({ response: 'SPAM' }));
    expect((await classify({ m: 'hello' }, { ai: fakeAi(run), useAi: false })).spam).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect((await classify({ m: 'hello' }, { ai: fakeAi(run), useAi: true })).spam).toBe(true);
    expect(run).toHaveBeenCalledOnce();
  });
});

describe('validation helpers', () => {
  it('matches hosts with wildcard support', () => {
    expect(hostMatches('example.com', 'example.com')).toBe(true);
    expect(hostMatches('www.example.com', '*.example.com')).toBe(true);
    expect(hostMatches('example.com', '*.example.com')).toBe(true);
    expect(hostMatches('evilexample.com', '*.example.com')).toBe(false);
  });

  it('accepts only public https webhook targets', () => {
    expect(isPublicHttpsUrl('https://hooks.example.com/x')).toBe(true);
    for (const bad of ['http://example.com', 'https://localhost/x', 'https://10.0.0.1/', 'https://[::1]/', 'https://a:b@example.com', 'https://intranet', 'nope']) {
      expect(isPublicHttpsUrl(bad)).toBe(false);
    }
    expect(webhookUrlSchema.safeParse('https://localhost').success).toBe(false);
  });

  it('normalises allowed origins lists', () => {
    expect(allowedOriginsSchema.parse(' Example.com, *.foo.org  example.com ')).toBe('example.com,*.foo.org');
    expect(allowedOriginsSchema.safeParse('http://example.com').success).toBe(false);
  });
});

describe('webhooks', () => {
  it('signs payloads with a timestamped HMAC', async () => {
    const sig = await signWebhook('whsec_x', 1700000000, '{"a":1}');
    expect(sig).toBe(`t=1700000000,v1=${await hmacSha256Hex('whsec_x', '1700000000.{"a":1}')}`);
  });

  const payload = { event: 'webhook.test' as const, form: { id: 'f', name: 'F' }, submission: { id: 's', data: {}, createdAt: 0 } };

  it('retries 5xx and network errors, then succeeds', async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new Error('reset'))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const result = await deliverWebhook('https://h.example.com', 's', payload, { fetchImpl, sleep: noSleep });
    expect(result).toEqual({ ok: true, status: 200, attempts: 3, error: null });
    const headers = fetchImpl.mock.calls[2]![1].headers as Record<string, string>;
    expect(headers['X-Formwell-Signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(describeDelivery(result)).toBe('delivered (200)');
  });

  it('does not retry 4xx', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('', { status: 404 }));
    const result = await deliverWebhook('https://h.example.com', 's', payload, { fetchImpl, sleep: noSleep });
    expect(result.attempts).toBe(1);
    expect(describeDelivery(result)).toBe('failed after 1 attempt: HTTP 404');
  });
});

describe('email', () => {
  const configured = { RESEND_API_KEY: 're_test', EMAIL_FROM: 'App <a@b.co>' };

  it('is a no-op when not configured', async () => {
    expect(emailConfigured({})).toBe(false);
    expect(await sendEmail({}, verifyEmailMessage('App', 'x@y.co', 'https://u'))).toEqual({ sent: false, error: 'email_not_configured' });
  });

  it('posts to the provider and reports failures', async () => {
    const okFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    expect(await sendEmail(configured, resetPasswordMessage('App', 'x@y.co', 'https://u'), okFetch)).toEqual({ sent: true });
    const sent = JSON.parse(okFetch.mock.calls[0]![1].body as string);
    expect(sent.to).toEqual(['x@y.co']);
    const badFetch = vi.fn().mockResolvedValue(new Response('nope', { status: 422 }));
    expect(await sendEmail(configured, resetPasswordMessage('App', 'x@y.co', 'https://u'), badFetch)).toEqual({ sent: false, error: 'provider_422' });
    const throwingFetch = vi.fn().mockRejectedValue(new Error('offline'));
    expect((await sendEmail(configured, resetPasswordMessage('App', 'x@y.co', 'https://u'), throwingFetch)).sent).toBe(false);
  });

  it('escapes submitted content and sets reply-to from an email field', () => {
    const msg = submissionMessage('App', 'owner@x.co', {
      formName: 'Contact', subject: null, data: { email: 'visitor@x.co', message: '<script>alert(1)</script>' }, dashboardUrl: 'https://app/x',
    });
    expect(msg.html).not.toContain('<script>');
    expect(msg.html).toContain('&lt;script&gt;');
    expect(msg.replyTo).toBe('visitor@x.co');
    expect(msg.subject).toBe('New submission: Contact');
    expect(escapeHtml(`"'&`)).toBe('&quot;&#39;&amp;');
  });
});

describe('turnstile', () => {
  it('verifies tokens and treats errors as failure', async () => {
    expect(await verifyTurnstile('s', null, '')).toBe(false);
    const good = vi.fn().mockResolvedValue(Response.json({ success: true }));
    expect(await verifyTurnstile('s', 'tok', '1.1.1.1', good)).toBe(true);
    expect(String(good.mock.calls[0]![1].body)).toContain('remoteip=1.1.1.1');
    expect(await verifyTurnstile('s', 'tok', '', vi.fn().mockResolvedValue(Response.json({ success: false })))).toBe(false);
    expect(await verifyTurnstile('s', 'tok', '', vi.fn().mockResolvedValue(new Response('', { status: 500 })))).toBe(false);
    expect(await verifyTurnstile('s', 'tok', '', vi.fn().mockRejectedValue(new Error('x')))).toBe(false);
  });
});

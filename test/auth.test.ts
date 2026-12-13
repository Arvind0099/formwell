import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { createEmailToken } from '../src/db/tokens';
import { BASE, call, json, PASSWORD, sessionCookie, signup, uniqueEmail } from './helpers';

describe('auth', () => {
  it('signs up, returns the account summary and a secure session cookie', async () => {
    const email = uniqueEmail();
    const res = await call('/api/auth/signup', { json: { email: email.toUpperCase(), password: PASSWORD, name: ' Ana ' } });
    expect(res.status).toBe(201);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/__Host-fw_session=.+HttpOnly/i);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const body = await json(res);
    expect(body.data.user).toMatchObject({ email, name: 'Ana', plan: 'free', emailVerified: false });
    expect(body.data.usage).toEqual({ used: 0, limit: 100 });
    expect(JSON.stringify(body)).not.toContain('password');
  });

  it('rejects duplicate emails, weak passwords and invalid emails', async () => {
    const { email } = await signup();
    expect((await call('/api/auth/signup', { json: { email, password: PASSWORD } })).status).toBe(409);
    const weak = await call('/api/auth/signup', { json: { email: uniqueEmail(), password: 'short' } });
    expect(weak.status).toBe(400);
    expect((await json(weak)).error?.message).toContain('at least 10');
    expect((await call('/api/auth/signup', { json: { email: 'not-an-email', password: PASSWORD } })).status).toBe(400);
  });

  it('logs in with the right password only, and logs out', async () => {
    const { email } = await signup();
    expect((await call('/api/auth/login', { json: { email, password: 'wrong-password' } })).status).toBe(401);
    expect((await call('/api/auth/login', { json: { email: uniqueEmail(), password: PASSWORD } })).status).toBe(401);
    const res = await call('/api/auth/login', { json: { email, password: PASSWORD } });
    expect(res.status).toBe(200);
    const cookie = sessionCookie(res);
    expect((await call('/api/auth/me', { cookie })).status).toBe(200);
    expect((await call('/api/auth/logout', { json: {}, cookie })).status).toBe(200);
    expect((await call('/api/auth/me', { cookie })).status).toBe(401);
  });

  it('requires a session for /me', async () => {
    expect((await call('/api/auth/me')).status).toBe(401);
    expect((await call('/api/auth/me', { cookie: '__Host-fw_session=forged' })).status).toBe(401);
  });

  it('rate-limits repeated failed logins for one account', async () => {
    const { email } = await signup();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await call('/api/auth/login', { json: { email, password: 'nope-nope-nope' } })).status);
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('blocks cross-site and non-JSON state changes (CSRF)', async () => {
    const { cookie } = await signup();
    const cross = await call('/api/forms', { json: { name: 'x' }, cookie, headers: { origin: 'https://evil.example' } });
    expect(cross.status).toBe(403);
    const formPost = await call('/api/forms', { method: 'POST', body: 'name=x', cookie, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(formPost.status).toBe(415);
    const sameSite = await call('/api/forms', { json: { name: 'ok' }, cookie, headers: { origin: BASE } });
    expect(sameSite.status).toBe(201);
  });

  it('verifies email with a single-use token', async () => {
    const { userId, cookie } = await signup();
    const token = await createEmailToken(env.DB, userId, 'verify');
    expect((await call('/api/auth/verify-email', { json: { token } })).status).toBe(200);
    expect((await call('/api/auth/verify-email', { json: { token } })).status).toBe(400);
    const me = await json(await call('/api/auth/me', { cookie }));
    expect(me.data.user.emailVerified).toBe(true);
  });

  it('resets the password, signs out other sessions and rejects reused tokens', async () => {
    const { userId, email, cookie } = await signup();
    const token = await createEmailToken(env.DB, userId, 'reset');
    expect((await call('/api/auth/reset-password', { json: { token, password: 'brand-new-password' } })).status).toBe(200);
    expect((await call('/api/auth/me', { cookie })).status).toBe(401);
    expect((await call('/api/auth/login', { json: { email, password: 'brand-new-password' } })).status).toBe(200);
    expect((await call('/api/auth/reset-password', { json: { token, password: 'another-password' } })).status).toBe(400);
  });

  it('answers forgot-password the same way for known and unknown emails', async () => {
    const { email } = await signup();
    const known = await json(await call('/api/auth/forgot-password', { json: { email } }));
    const unknown = await json(await call('/api/auth/forgot-password', { json: { email: uniqueEmail() } }));
    expect(known).toEqual(unknown);
  });

  it('sends verification mail when email is configured', async () => {
    const { cookie } = await signup();
    expect((await call('/api/auth/resend-verification', { json: {}, cookie })).status).toBe(503);
    const fetchSpy = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input instanceof Request ? input.url : input));
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    try {
      const res = await call('/api/auth/resend-verification', { json: {}, cookie, envOverrides: { RESEND_API_KEY: 're_x', EMAIL_FROM: 'A <a@b.co>' } });
      expect(res.status).toBe(200);
      expect(calls).toContain('https://api.resend.com/emails');
    } finally {
      globalThis.fetch = fetchSpy;
    }
  });

  it('returns JSON errors for malformed bodies and unknown API routes', async () => {
    const res = await call('/api/auth/login', { method: 'POST', body: '{oops', headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(400);
    expect((await json(res)).error?.code).toBe('invalid_json');
    expect((await call('/api/nope')).status).toBe(404);
    expect((await json(await call('/api/health'))).data.status).toBe('ok');
  });
});

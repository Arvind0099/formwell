import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { app } from '../src/index';
import type { Env } from '../src/env';
import type { PlanId } from '../src/lib/plans';

export const BASE = 'https://formwell.test';

export interface CallOptions {
  method?: string;
  json?: unknown;
  body?: BodyInit;
  headers?: Record<string, string>;
  cookie?: string;
  ip?: string;
  envOverrides?: Partial<Env>;
}

let ipCounter = 0;
/** Unique client IP per call so tests don't trip each other's rate limits unless they mean to. */
export function freshIp(): string {
  ipCounter += 1;
  return `203.0.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

export async function call(path: string, options: CallOptions = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  if (options.json !== undefined) headers.set('content-type', 'application/json');
  if (options.cookie) headers.set('cookie', options.cookie);
  headers.set('cf-connecting-ip', options.ip ?? freshIp());
  const request = new Request(`${BASE}${path}`, {
    method: options.method ?? (options.json !== undefined || options.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
    redirect: 'manual',
  });
  const ctx = createExecutionContext();
  const response = await app.fetch(request, { ...env, ...options.envOverrides }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

export async function json<T = any>(response: Response): Promise<{ ok: boolean; data: T; error: { code: string; message: string } | null }> {
  return (await response.json()) as { ok: boolean; data: T; error: { code: string; message: string } | null };
}

export function sessionCookie(response: Response): string {
  const header = response.headers.get('set-cookie') ?? '';
  const match = header.match(/__Host-fw_session=([^;]+)/);
  if (!match) throw new Error(`No session cookie in: ${header}`);
  return `__Host-fw_session=${match[1]}`;
}

let userCounter = 0;
export function uniqueEmail(prefix = 'user'): string {
  userCounter += 1;
  return `${prefix}${userCounter}-${Date.now()}@example.com`;
}

export const PASSWORD = 'correct-horse-battery';

export async function signup(options: { email?: string; plan?: PlanId; verified?: boolean } = {}) {
  const email = options.email ?? uniqueEmail();
  const res = await call('/api/auth/signup', { json: { email, password: PASSWORD, name: 'Test User' } });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${await res.text()}`);
  const body = await json(res);
  const userId = body.data.user.id as string;
  if (options.plan && options.plan !== 'free') {
    await env.DB.prepare('UPDATE users SET plan = ?2 WHERE id = ?1').bind(userId, options.plan).run();
  }
  if (options.verified) {
    await env.DB.prepare('UPDATE users SET email_verified_at = 1 WHERE id = ?1').bind(userId).run();
  }
  return { cookie: sessionCookie(res), userId, email };
}

export async function createFormFor(cookie: string, name = 'Contact'): Promise<{ id: string; endpoint: string; webhookSecret: string }> {
  const res = await call('/api/forms', { json: { name }, cookie });
  if (res.status !== 201) throw new Error(`form create failed: ${res.status} ${await res.text()}`);
  return (await json(res)).data;
}

export function urlencoded(fields: Record<string, string>, headers: Record<string, string> = {}): CallOptions {
  return {
    method: 'POST',
    body: new URLSearchParams(fields).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', ...headers },
  };
}

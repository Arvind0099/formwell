import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { findUserByApiKey } from '../db/apiKeys';
import { findSessionUser } from '../db/sessions';
import type { AppEnv } from '../env';
import { fail } from '../lib/http';
import { getPlan } from '../lib/plans';

/** __Host- prefix: cookie is Secure, host-only and path=/ — cannot be set by subdomains. */
export const SESSION_COOKIE = '__Host-fw_session';

export function setSessionCookie(c: Context, token: string, expiresAt: number): void {
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', expires: new Date(expiresAt) });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true });
}

export function readSessionToken(c: Context): string | undefined {
  return getCookie(c, SESSION_COOKIE);
}

export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get('sessionId')) {
    await next(); // already authenticated by an earlier router sharing this path prefix
    return undefined;
  }
  const token = readSessionToken(c);
  const found = token ? await findSessionUser(c.env.DB, token) : null;
  if (!token || !found) return fail(c, 401, 'unauthorized', 'Please sign in to continue.');
  if (found.renewedExpiresAt) setSessionCookie(c, token, found.renewedExpiresAt);
  c.set('user', found.user);
  c.set('sessionId', found.sessionId);
  await next();
  return undefined;
};

/** Bearer API keys for the public REST API. Only plans with API access may use them. */
export const requireApiKey: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header('authorization') ?? '';
  const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const user = key ? await findUserByApiKey(c.env.DB, key) : null;
  if (!user) return fail(c, 401, 'invalid_api_key', 'Missing or invalid API key.');
  if (!getPlan(user.plan).apiAccess) return fail(c, 403, 'upgrade_required', 'API access is part of the Business plan.');
  c.set('user', user);
  await next();
  return undefined;
};

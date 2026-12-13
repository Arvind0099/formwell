import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { sha256Hex } from './crypto';

/** Every JSON API response uses this envelope. */
export interface ApiEnvelope<T> {
  ok: boolean;
  data: T | null;
  error: { code: string; message: string } | null;
}

/** Thrown inside handlers; converted to an envelope by the app error handler. */
export class HttpError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function ok<T>(c: Context, data: T, status: ContentfulStatusCode = 200): Response {
  const body: ApiEnvelope<T> = { ok: true, data, error: null };
  return c.json(body, status);
}

export function fail(c: Context, status: ContentfulStatusCode, code: string, message: string): Response {
  const body: ApiEnvelope<null> = { ok: false, data: null, error: { code, message } };
  return c.json(body, status);
}

export function clientIp(c: Context): string {
  return c.req.header('cf-connecting-ip') ?? c.req.header('x-real-ip') ?? '';
}

/** Salted, truncated hash of the client IP so raw addresses are never stored. */
export async function hashIp(salt: string | undefined, ip: string): Promise<string | null> {
  if (!ip) return null;
  return (await sha256Hex(`${salt ?? 'formwell'}:${ip}`)).slice(0, 32);
}

export function appOrigin(c: Context): string {
  const configured = (c.env as { APP_URL?: string } | undefined)?.APP_URL?.replace(/\/+$/, '');
  return configured || new URL(c.req.url).origin;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

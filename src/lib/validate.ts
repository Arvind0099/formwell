import type { Context } from 'hono';
import { z } from 'zod';
import { HttpError } from './http';

/** Reads a JSON body and validates it, throwing a 400 with the first issue on failure. */
export async function parseJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.');
  }
  const result = schema.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    throw new HttpError(400, 'invalid_input', `${where}${issue?.message ?? 'Invalid input.'}`);
  }
  return result.data;
}

export const emailSchema = z.email('Enter a valid email address.').max(254).transform((v) => v.trim().toLowerCase());
export const passwordSchema = z.string().min(10, 'Password must be at least 10 characters.').max(200);

const hostPattern = /^(\*\.)?([a-z0-9-]+\.)*[a-z0-9-]+(:\d{1,5})?$/i;

/** Comma/space separated host list, e.g. "example.com, *.example.org, localhost:3000". */
export const allowedOriginsSchema = z
  .string()
  .max(1000)
  .transform((v) => v.split(/[\s,]+/).map((h) => h.trim().toLowerCase()).filter(Boolean))
  .refine((hosts) => hosts.length <= 20, 'At most 20 domains.')
  .refine((hosts) => hosts.every((h) => hostPattern.test(h)), 'Use plain domains like example.com or *.example.com.')
  .transform((hosts) => [...new Set(hosts)].join(','));

export const httpUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => {
    try {
      const url = new URL(v);
      return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
      return false;
    }
  }, 'Enter a full URL starting with https://');

/** Webhook targets must be public HTTPS hosts. */
export const webhookUrlSchema = httpUrlSchema.refine((v) => isPublicHttpsUrl(v), 'Webhook URL must be a public https:// address.');

export function isPublicHttpsUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/\.+$/, ''); // "localhost." resolves like "localhost"
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) return false; // no IP literals
  return host.includes('.');
}

/** Matches a hostname against an allow-list entry, supporting "*.example.com". */
export function hostMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase();
  const p = pattern.toLowerCase().replace(/:\d+$/, ''); // an entry like localhost:4000 matches by hostname
  if (p.startsWith('*.')) {
    const base = p.slice(2);
    return h === base || h.endsWith(`.${base}`);
  }
  return h === p;
}

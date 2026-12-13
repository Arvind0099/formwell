import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env';
import { appOrigin, fail } from '../lib/http';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Paths the Worker answers itself; static assets get their CSP from public/_headers. */
const WORKER_PATHS = ['/api/', '/f/', '/webhooks/'];
/** Worker responses are JSON or tiny self-contained HTML pages: no scripts, no external loads. */
const WORKER_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/**
 * CSRF defence for cookie-authenticated JSON APIs, layered on SameSite=Lax cookies:
 * unsafe requests must come from our own origin and must be JSON (which cross-site forms cannot send
 * without a CORS preflight that we never approve).
 */
export const csrfGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (SAFE_METHODS.has(c.req.method)) return next();
  if (c.req.header('authorization')?.startsWith('Bearer ')) return next(); // API keys are not ambient credentials
  const origin = c.req.header('origin');
  const allowed = new Set([new URL(c.req.url).origin, appOrigin(c)]);
  if (origin && !allowed.has(origin)) return fail(c, 403, 'bad_origin', 'Cross-site request blocked.');
  const type = c.req.header('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) {
    return fail(c, 415, 'json_required', 'Send requests as application/json.');
  }
  return next();
};

/** Baseline headers for every Worker-generated response (static assets get theirs from public/_headers). */
export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (!c.res.headers.has('X-Frame-Options')) c.res.headers.set('X-Frame-Options', 'DENY');
  if (c.req.path.startsWith('/api/')) c.res.headers.set('Cache-Control', 'no-store');
  if (WORKER_PATHS.some((p) => c.req.path.startsWith(p))) {
    c.res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (!c.res.headers.has('Content-Security-Policy')) c.res.headers.set('Content-Security-Policy', WORKER_CSP);
  }
};

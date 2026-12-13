import { Hono, type Context } from 'hono';
import { getFormById, type FormRow } from '../db/forms';
import { getMonthlyUsage, recordSubmission, setWebhookStatus, type SubmissionData, type SubmissionRow } from '../db/submissions';
import { findUserById, type UserRow } from '../db/users';
import type { AppEnv, Env } from '../env';
import { emailConfigured, sendEmail, submissionMessage } from '../lib/email';
import { appOrigin, clientIp, escapeHtml, hashIp } from '../lib/http';
import { parseSubmission, SubmissionParseError, type SubmissionMeta } from '../lib/parseSubmission';
import { getPlan } from '../lib/plans';
import { consumeRateLimit } from '../lib/rateLimit';
import { classify, type SpamVerdict } from '../lib/spam';
import { verifyTurnstile } from '../lib/turnstile';
import { hostMatches } from '../lib/validate';
import { deliverWebhook, describeDelivery } from '../lib/webhook';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PER_IP_PER_MINUTE = 10;
const PER_FORM_PER_MINUTE = 120;
/** Caps that stop a bot flood from turning into an email flood or unbounded spam storage. */
const NOTIFY_EMAILS_PER_FORM_PER_HOUR = 60;
const SPAM_STORED_PER_FORM_PER_DAY = 500;

type Ctx = Context<AppEnv>;

function requestHost(c: Ctx): string | null {
  for (const header of ['origin', 'referer']) {
    const value = c.req.header(header);
    if (!value || value === 'null') continue;
    try {
      return new URL(value).hostname.toLowerCase(); // ports are ignored: "localhost" matches localhost:4000
    } catch {
      /* ignore malformed header */
    }
  }
  return null;
}

function wantsJson(c: Ctx): boolean {
  const accept = c.req.header('accept') ?? '';
  const type = c.req.header('content-type') ?? '';
  return type.includes('application/json') || c.req.header('x-requested-with') !== undefined || (accept.includes('application/json') && !accept.includes('text/html'));
}

function allowedHosts(form: FormRow): string[] {
  return form.allowed_origins ? form.allowed_origins.split(',') : [];
}

function originAllowed(form: FormRow, host: string | null): boolean {
  const hosts = allowedHosts(form);
  if (hosts.length === 0) return true;
  return host !== null && hosts.some((pattern) => hostMatches(host, pattern));
}

/**
 * Picks where to send the browser after a classic form post. `_next` is honoured only for the page's own
 * site or the form's allowed domains, so the endpoint can't be used as an open redirect.
 */
export function resolveRedirect(form: FormRow, next: string | null, host: string | null, origin: string): string {
  if (next) {
    try {
      const url = new URL(next);
      const trusted = allowedHosts(form).some((p) => hostMatches(url.hostname, p)) || (host !== null && url.hostname.toLowerCase() === host);
      if ((url.protocol === 'https:' || url.protocol === 'http:') && trusted) return url.toString();
    } catch {
      /* fall through to defaults */
    }
  }
  return form.redirect_url ?? `${origin}/thanks?form=${encodeURIComponent(form.id)}`;
}

function corsHeaders(c: Ctx): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': c.req.header('origin') ?? '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Requested-With',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function errorPage(appName: string, title: string, message: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<meta name="robots" content="noindex"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#faf9f6;color:#16171a;font:16px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:20px}main{max-width:460px;text-align:center;background:#fff;border:1px solid #e6e3dc;border-radius:14px;padding:32px}h1{font-size:1.4rem;letter-spacing:-.02em;margin:0 0 8px}a{color:#0b6e4f}</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><p>Use your browser’s back button to return to the form.</p><p style="opacity:.5;font-size:.8rem">Powered by ${escapeHtml(appName)}</p></main></body></html>`;
}

function reject(c: Ctx, status: 400 | 402 | 403 | 404 | 413 | 415 | 429, code: string, message: string): Response {
  if (wantsJson(c)) return c.json({ ok: false, data: null, error: { code, message } }, status, corsHeaders(c));
  return c.html(errorPage(c.env.APP_NAME, 'Your message was not sent', message), status);
}

function success(c: Ctx, form: FormRow, meta: SubmissionMeta, id: string | null): Response {
  const target = resolveRedirect(form, meta.next, requestHost(c), appOrigin(c));
  if (wantsJson(c)) return c.json({ ok: true, data: { id, redirect: target }, error: null }, 200, corsHeaders(c));
  return c.redirect(target, 303);
}

interface AfterSubmit {
  env: Env;
  form: FormRow;
  owner: UserRow;
  row: SubmissionRow;
  data: SubmissionData;
  subject: string | null;
  origin: string;
}

/** Notifications run after the response is sent; failures are logged, never surfaced to the visitor. */
async function afterSubmit({ env, form, owner, row, data, subject, origin }: AfterSubmit): Promise<void> {
  const plan = getPlan(owner.plan);
  const tasks: Promise<unknown>[] = [];
  if (form.notify_email === 1 && owner.email_verified_at && emailConfigured(env)
    && (await consumeRateLimit(env.DB, `notify:${form.id}`, NOTIFY_EMAILS_PER_FORM_PER_HOUR, HOUR)).allowed) {
    const dashboardUrl = `${origin}/app/#/forms/${form.id}`;
    tasks.push(sendEmail(env, submissionMessage(env.APP_NAME, owner.email, { formName: form.name, subject, data, dashboardUrl })));
  }
  if (plan.webhooks && form.webhook_url) {
    const payload = { event: 'submission.created' as const, form: { id: form.id, name: form.name }, submission: { id: row.id, data, createdAt: row.created_at } };
    tasks.push(
      deliverWebhook(form.webhook_url, form.webhook_secret, payload, { appName: env.APP_NAME }).then((result) =>
        setWebhookStatus(env.DB, row.id, describeDelivery(result)),
      ),
    );
  }
  const results = await Promise.allSettled(tasks);
  for (const r of results) if (r.status === 'rejected') console.error('after_submit_failed', { formId: form.id, error: String(r.reason) });
}

/** Per-visitor limit first: a blocked IP must not keep draining the shared per-form bucket real visitors rely on. */
async function checkLimits(c: Ctx, form: FormRow, ipHash: string | null): Promise<Response | null> {
  const limited = () => reject(c, 429, 'rate_limited', 'Too many submissions. Please wait a minute and try again.');
  const perIp = await consumeRateLimit(c.env.DB, `ingest-ip:${form.id}:${ipHash ?? 'none'}`, PER_IP_PER_MINUTE, MINUTE);
  if (!perIp.allowed) return limited();
  const perForm = await consumeRateLimit(c.env.DB, `ingest-form:${form.id}`, PER_FORM_PER_MINUTE, MINUTE);
  return perForm.allowed ? null : limited();
}

async function overQuota(db: D1Database, owner: UserRow): Promise<boolean> {
  return (await getMonthlyUsage(db, owner.id)) >= getPlan(owner.plan).monthlySubmissions;
}

async function verdictFor(c: Ctx, form: FormRow, owner: UserRow, fields: SubmissionData, meta: SubmissionMeta): Promise<SpamVerdict | 'turnstile_failed'> {
  if (form.turnstile_secret && !(await verifyTurnstile(form.turnstile_secret, meta.turnstileToken, clientIp(c)))) return 'turnstile_failed';
  const useAi = form.ai_spam_filter === 1 && getPlan(owner.plan).aiSpamFilter;
  return classify(fields, { ai: c.env.AI, useAi });
}

export const ingestRoutes = new Hono<AppEnv>();

ingestRoutes.options('/:formId', (c) => c.body(null, 204, corsHeaders(c)));

ingestRoutes.get('/:formId', (c) =>
  c.html(errorPage(c.env.APP_NAME, 'This is a form endpoint', 'Point your HTML form’s action at this URL with method="POST". Opening it directly does nothing.')),
);

ingestRoutes.post('/:formId', async (c) => {
  const form = await getFormById(c.env.DB, c.req.param('formId'));
  if (!form || form.enabled !== 1) return reject(c, 404, 'form_not_found', 'This form does not exist or is no longer accepting submissions.');
  const owner = await findUserById(c.env.DB, form.user_id);
  if (!owner) return reject(c, 404, 'form_not_found', 'This form does not exist or is no longer accepting submissions.');
  if (!originAllowed(form, requestHost(c))) return reject(c, 403, 'origin_not_allowed', 'This form only accepts submissions from its own website.');

  const ipHash = await hashIp(c.env.IP_SALT, clientIp(c));
  const limited = await checkLimits(c, form, ipHash);
  if (limited) return limited;

  let parsed;
  try {
    parsed = await parseSubmission(c.req.raw);
  } catch (err) {
    if (err instanceof SubmissionParseError) return reject(c, err.status, err.code, err.message);
    throw err;
  }
  const { fields, meta } = parsed;
  if (meta.honeypot) return success(c, form, meta, null); // bot: pretend it worked, store nothing

  // Cheap quota check before Turnstile and the AI call, so an over-quota form costs nothing to hammer.
  const quotaExceeded = () => reject(c, 429, 'quota_exceeded', 'This form has reached its monthly submission limit. Please contact the site owner another way.');
  if (await overQuota(c.env.DB, owner)) return quotaExceeded();

  const verdict = await verdictFor(c, form, owner, fields, meta);
  if (verdict === 'turnstile_failed') return reject(c, 403, 'captcha_failed', 'Please complete the verification challenge and try again.');
  if (verdict.spam && !(await consumeRateLimit(c.env.DB, `spam-store:${form.id}`, SPAM_STORED_PER_FORM_PER_DAY, DAY)).allowed) {
    return success(c, form, meta, null); // spam flood: acknowledge, keep nothing
  }

  const row = await recordSubmission(c.env.DB, {
    formId: form.id, userId: owner.id, data: fields, isSpam: verdict.spam, spamReason: verdict.reason, ipHash,
    userAgent: c.req.header('user-agent') ?? null, referrer: c.req.header('referer') ?? null,
    country: (c.req.raw.cf?.country as string | undefined) ?? null,
  });
  if (!verdict.spam) {
    c.executionCtx.waitUntil(afterSubmit({ env: c.env, form, owner, row, data: fields, subject: meta.subject, origin: appOrigin(c) }));
  }
  return success(c, form, meta, row.id);
});

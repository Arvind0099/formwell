import { Hono } from 'hono';
import { purgeSubmissionsForPlan } from './db/submissions';
import type { AppEnv, Env } from './env';
import { fail, HttpError, ok } from './lib/http';
import { PLANS } from './lib/plans';
import { claimDailyRun, purgeExpiredRateLimits } from './lib/rateLimit';
import { csrfGuard, securityHeaders } from './middleware/security';
import { accountRoutes } from './routes/account';
import { apiV1Routes } from './routes/apiV1';
import { authRoutes } from './routes/auth';
import { billingRoutes, billingWebhookRoutes } from './routes/billing';
import { formRoutes } from './routes/forms';
import { ingestRoutes } from './routes/ingest';
import { overviewRoutes } from './routes/overview';
import { submissionRoutes } from './routes/submissions';

const DAY_MS = 86_400_000;
/** Monthly usage rows older than this are no longer needed for quotas or the dashboard. */
const USAGE_KEEP_DAYS = 400;

export const app = new Hono<AppEnv>();

app.use('*', securityHeaders);

// Public form endpoint (CORS-enabled, no cookies) and provider webhooks.
app.route('/f', ingestRoutes);
app.route('/webhooks', billingWebhookRoutes);
app.route('/api/v1', apiV1Routes);

// Cookie-authenticated dashboard API.
app.use('/api/*', csrfGuard);
app.get('/api/health', (c) => ok(c, { status: 'ok', time: Date.now() }));
app.route('/api/auth', authRoutes);
app.route('/api/overview', overviewRoutes);
app.route('/api/forms', formRoutes);
app.route('/api/forms', submissionRoutes);
app.route('/api/account', accountRoutes);
app.route('/api/billing', billingRoutes);

app.notFound(async (c) => {
  if (c.req.path.startsWith('/api/') || !c.env.ASSETS) return fail(c, 404, 'not_found', 'Not found.');
  return c.env.ASSETS.fetch(c.req.raw);
});

app.onError((err, c) => {
  if (err instanceof HttpError) return fail(c, err.status, err.code, err.message);
  console.error('unhandled_error', { path: c.req.path, method: c.req.method, error: err.message, stack: err.stack });
  return fail(c, 500, 'internal_error', 'Something went wrong on our side. Please try again.');
});

/** Runs one maintenance step; a failure is logged and never stops the steps after it. */
async function step<T>(name: string, run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (err) {
    console.error('maintenance_step_failed', { step: name, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Daily housekeeping: expire sessions/tokens/rate-limit rows and enforce each plan's retention window. */
export async function runMaintenance(env: Env, now: number = Date.now()): Promise<Record<string, number>> {
  const db = env.DB;
  const oldestUsagePeriod = new Date(now - USAGE_KEEP_DAYS * DAY_MS).toISOString().slice(0, 7);
  await step('expire_rows', () => db.batch([
    db.prepare('DELETE FROM sessions WHERE expires_at < ?1').bind(now),
    db.prepare('DELETE FROM email_tokens WHERE expires_at < ?1').bind(now),
    db.prepare('DELETE FROM billing_events WHERE created_at < ?1').bind(now - 90 * DAY_MS),
    db.prepare('DELETE FROM usage WHERE period < ?1').bind(oldestUsagePeriod),
  ]));
  await step('rate_limits', () => purgeExpiredRateLimits(db, now));
  const purged: Record<string, number> = {};
  for (const plan of Object.values(PLANS)) {
    if (plan.retentionDays === null) continue;
    const cutoff = now - plan.retentionDays * DAY_MS;
    purged[plan.id] = (await step(`retention_${plan.id}`, () => purgeSubmissionsForPlan(db, plan.id, cutoff))) ?? 0;
  }
  console.log('maintenance_complete', purged);
  return purged;
}

/** UTC day this isolate last tried to claim maintenance, so the claim costs one D1 write per isolate per day. */
let lastMaintenanceAttemptDay = '';

/**
 * Runs daily maintenance from ordinary traffic, for accounts that cannot spare a cron trigger.
 * The first request of each UTC day (across all isolates) wins the claim and runs it in the background.
 */
function maybeRunDailyMaintenance(env: Env, ctx: ExecutionContext): void {
  const today = new Date().toISOString().slice(0, 10);
  if (lastMaintenanceAttemptDay === today) return;
  lastMaintenanceAttemptDay = today;
  ctx.waitUntil(
    claimDailyRun(env.DB, 'maintenance')
      .then((claimed) => (claimed ? runMaintenance(env) : null))
      .catch((err) => console.error('maintenance_claim_failed', { error: err instanceof Error ? err.message : String(err) })),
  );
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    maybeRunDailyMaintenance(env, ctx);
    return app.fetch(request, env, ctx);
  },
  // Used when a cron trigger is configured (see "triggers" in wrangler.jsonc); the claim stops a double run.
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(claimDailyRun(env.DB, 'maintenance').then((claimed) => (claimed ? runMaintenance(env) : null)));
  },
} satisfies ExportedHandler<Env>;

import { Hono } from 'hono';
import { listForms } from '../db/forms';
import { dailyCounts, recentSubmissionsForUser, toSubmissionDTO } from '../db/submissions';
import type { AppEnv } from '../env';
import { emailConfigured } from '../lib/email';
import { ok } from '../lib/http';
import { requireSession } from '../middleware/auth';
import { accountSummary } from './auth';

const RECENT_LIMIT = 8;
const CHART_DAYS = 30;

export const overviewRoutes = new Hono<AppEnv>();
overviewRoutes.use('*', requireSession);

overviewRoutes.get('/', async (c) => {
  const user = c.get('user');
  const forms = await listForms(c.env.DB, user.id);
  const [summary, series, recent] = await Promise.all([
    accountSummary(c.env.DB, user),
    dailyCounts(c.env.DB, forms.map((f) => f.id), CHART_DAYS),
    recentSubmissionsForUser(c.env.DB, user.id, RECENT_LIMIT),
  ]);
  return ok(c, {
    ...summary,
    emailEnabled: emailConfigured(c.env),
    totals: {
      forms: forms.length,
      activeForms: forms.filter((f) => f.enabled === 1).length,
      submissions: forms.reduce((n, f) => n + f.submission_count, 0),
    },
    series: { days: CHART_DAYS, points: series },
    recent: recent.map((r) => ({ ...toSubmissionDTO(r), formName: r.form_name })),
  });
});

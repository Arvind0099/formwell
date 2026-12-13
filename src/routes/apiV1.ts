import { Hono } from 'hono';
import { listForms } from '../db/forms';
import { listSubmissions, toSubmissionDTO } from '../db/submissions';
import type { AppEnv } from '../env';
import { appOrigin, ok } from '../lib/http';
import { requireApiKey } from '../middleware/auth';
import { formResponse, ownedForm } from './forms';
import { pageQuery } from './submissions';

/** Read-only REST API for Business plans: Authorization: Bearer fw_live_… */
export const apiV1Routes = new Hono<AppEnv>();
apiV1Routes.use('*', requireApiKey);

apiV1Routes.get('/forms', async (c) => {
  const origin = appOrigin(c);
  const forms = await listForms(c.env.DB, c.get('user').id);
  return ok(c, forms.map((f) => {
    const { webhookSecret: _secret, ...rest } = formResponse(f, origin);
    return rest;
  }));
});

apiV1Routes.get('/forms/:formId/submissions', async (c) => {
  const form = await ownedForm(c.env.DB, c.get('user').id, c.req.param('formId'));
  const page = await listSubmissions(c.env.DB, form.id, pageQuery((k) => c.req.query(k)));
  return ok(c, { items: page.items.map(toSubmissionDTO), nextCursor: page.nextCursor });
});

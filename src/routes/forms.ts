import { Hono } from 'hono';
import { z } from 'zod';
import { audit } from '../db/audit';
import { countForms, createForm, deleteForm, getFormForUser, listForms, newWebhookSecret, toFormDTO, updateForm, type FormPatch, type FormRow } from '../db/forms';
import { dailyCounts } from '../db/submissions';
import type { AppEnv } from '../env';
import { appOrigin, fail, HttpError, ok } from '../lib/http';
import { getPlan, type Plan } from '../lib/plans';
import { allowedOriginsSchema, httpUrlSchema, parseJson, webhookUrlSchema } from '../lib/validate';
import { deliverWebhook, describeDelivery } from '../lib/webhook';
import { requireSession } from '../middleware/auth';
import { limitOrThrow } from './auth';

const HOUR = 3_600_000;
const TEST_WEBHOOKS_PER_HOUR = 20;

const createSchema = z.object({ name: z.string().trim().min(1, 'Give the form a name.').max(80) });

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean(),
    notifyEmail: z.boolean(),
    redirectUrl: z.preprocess(emptyToNull, httpUrlSchema.nullable()),
    allowedOrigins: allowedOriginsSchema,
    webhookUrl: z.preprocess(emptyToNull, webhookUrlSchema.nullable()),
    aiSpamFilter: z.boolean(),
    turnstileSecret: z.preprocess(emptyToNull, z.string().trim().max(200).nullable()),
  })
  .partial()
  .strict();

type PatchInput = z.infer<typeof patchSchema>;

function requireFeature(enabled: boolean, feature: string, plan: Plan): void {
  if (!enabled) throw new HttpError(402, 'upgrade_required', `${feature} is not included in the ${plan.name} plan. Upgrade to unlock it.`);
}

/**
 * Paid features are gated only when they are being switched on or changed, so a downgraded user can still
 * save other settings on a form that has them on (ingest ignores them while the plan lacks the feature).
 */
function toPatch(input: PatchInput, plan: Plan, current: FormRow, origin: string): FormPatch {
  if (input.webhookUrl && input.webhookUrl !== current.webhook_url) {
    requireFeature(plan.webhooks, 'Webhooks', plan);
    if (new URL(input.webhookUrl).host === new URL(origin).host) {
      throw new HttpError(400, 'invalid_webhook', 'A webhook can’t point back at Formwell itself.');
    }
  }
  if (input.aiSpamFilter && current.ai_spam_filter !== 1) requireFeature(plan.aiSpamFilter, 'The AI spam filter', plan);
  const bool = (v: boolean | undefined) => (v === undefined ? undefined : v ? 1 : 0);
  return {
    name: input.name,
    enabled: bool(input.enabled),
    notify_email: bool(input.notifyEmail),
    redirect_url: input.redirectUrl,
    allowed_origins: input.allowedOrigins,
    webhook_url: input.webhookUrl,
    ai_spam_filter: bool(input.aiSpamFilter),
    turnstile_secret: input.turnstileSecret,
  };
}

export function formResponse(row: FormRow, origin: string) {
  return { ...toFormDTO(row), endpoint: `${origin}/f/${row.id}` };
}

export const formRoutes = new Hono<AppEnv>();
formRoutes.use('*', requireSession);

/** Loads a form owned by the signed-in user or throws 404 (never 403, so ids can't be probed). */
export async function ownedForm(db: D1Database, userId: string, formId: string): Promise<FormRow> {
  const form = await getFormForUser(db, userId, formId);
  if (!form) throw new HttpError(404, 'not_found', 'Form not found.');
  return form;
}

formRoutes.get('/', async (c) => {
  const rows = await listForms(c.env.DB, c.get('user').id);
  const origin = appOrigin(c);
  return ok(c, rows.map((r) => formResponse(r, origin)));
});

formRoutes.post('/', async (c) => {
  const user = c.get('user');
  const plan = getPlan(user.plan);
  const { name } = await parseJson(c, createSchema);
  if (plan.maxForms !== null && (await countForms(c.env.DB, user.id)) >= plan.maxForms) {
    return fail(c, 402, 'upgrade_required', `The ${plan.name} plan includes ${plan.maxForms} forms. Upgrade for unlimited forms.`);
  }
  const form = await createForm(c.env.DB, user.id, name);
  await audit(c.env.DB, user.id, 'form.created', `${form.id} ${form.name}`);
  return ok(c, formResponse(form, appOrigin(c)), 201);
});

formRoutes.get('/:formId', async (c) => {
  const form = await ownedForm(c.env.DB, c.get('user').id, c.req.param('formId'));
  return ok(c, formResponse(form, appOrigin(c)));
});

formRoutes.patch('/:formId', async (c) => {
  const user = c.get('user');
  const form = await ownedForm(c.env.DB, user.id, c.req.param('formId'));
  const patch = toPatch(await parseJson(c, patchSchema), getPlan(user.plan), form, appOrigin(c));
  const updated = await updateForm(c.env.DB, form.id, patch);
  if (!updated) throw new HttpError(404, 'not_found', 'Form not found.');
  const changed = Object.keys(patch).filter((k) => patch[k as keyof FormPatch] !== undefined);
  await audit(c.env.DB, user.id, 'form.updated', `${form.id}: ${changed.join(', ')}`);
  return ok(c, formResponse(updated, appOrigin(c)));
});

formRoutes.delete('/:formId', async (c) => {
  const user = c.get('user');
  const form = await ownedForm(c.env.DB, user.id, c.req.param('formId'));
  await deleteForm(c.env.DB, form.id);
  await audit(c.env.DB, user.id, 'form.deleted', `${form.id} ${form.name}`);
  return ok(c, { deleted: true });
});

formRoutes.post('/:formId/rotate-secret', async (c) => {
  const user = c.get('user');
  const form = await ownedForm(c.env.DB, user.id, c.req.param('formId'));
  const updated = await updateForm(c.env.DB, form.id, { webhook_secret: newWebhookSecret() });
  await audit(c.env.DB, user.id, 'form.webhook_secret_rotated', form.id);
  return ok(c, formResponse(updated ?? form, appOrigin(c)));
});

formRoutes.post('/:formId/test-webhook', async (c) => {
  const user = c.get('user');
  const form = await ownedForm(c.env.DB, user.id, c.req.param('formId'));
  requireFeature(getPlan(user.plan).webhooks, 'Webhooks', getPlan(user.plan));
  if (!form.webhook_url) return fail(c, 400, 'no_webhook', 'Add a webhook URL first.');
  await limitOrThrow(c.env.DB, `test-webhook:${form.id}`, TEST_WEBHOOKS_PER_HOUR, HOUR);
  const result = await deliverWebhook(
    form.webhook_url,
    form.webhook_secret,
    { event: 'webhook.test', form: { id: form.id, name: form.name }, submission: { id: 'sub_test', data: { message: 'This is a test delivery.' }, createdAt: Date.now() } },
    { appName: c.env.APP_NAME },
  );
  return ok(c, { ...result, summary: describeDelivery(result) });
});

formRoutes.get('/:formId/stats', async (c) => {
  const form = await ownedForm(c.env.DB, c.get('user').id, c.req.param('formId'));
  const days = Math.min(90, Math.max(7, Number(c.req.query('days') ?? 30) || 30));
  return ok(c, { days, series: await dailyCounts(c.env.DB, [form.id], days) });
});

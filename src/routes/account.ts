import { Hono } from 'hono';
import { z } from 'zod';
import { createApiKey, deleteApiKey, listApiKeys, MAX_API_KEYS, toApiKeyDTO } from '../db/apiKeys';
import { audit, listAudit } from '../db/audit';
import { listForms, toFormDTO } from '../db/forms';
import { deleteUserSessions } from '../db/sessions';
import { iterateSubmissions, toSubmissionDTO } from '../db/submissions';
import { deleteUser, toPublicUser, updateUserName, updateUserPassword } from '../db/users';
import type { AppEnv } from '../env';
import { verifyPassword } from '../lib/crypto';
import { clientIp, fail, hashIp, HttpError, ok } from '../lib/http';
import { getPlan } from '../lib/plans';
import { parseJson, passwordSchema } from '../lib/validate';
import { clearSessionCookie, requireSession } from '../middleware/auth';

const profileSchema = z.object({ name: z.string().trim().max(80) });
const passwordChangeSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordSchema });
const deleteSchema = z.object({ password: z.string().min(1).max(200) });
const apiKeySchema = z.object({ name: z.string().trim().min(1, 'Name the key so you can recognise it later.').max(60) });

export const accountRoutes = new Hono<AppEnv>();
accountRoutes.use('*', requireSession);

async function assertPassword(hash: string, password: string): Promise<void> {
  if (!(await verifyPassword(password, hash))) throw new HttpError(403, 'wrong_password', 'Your current password is incorrect.');
}

accountRoutes.patch('/', async (c) => {
  const user = c.get('user');
  const { name } = await parseJson(c, profileSchema);
  await updateUserName(c.env.DB, user.id, name);
  return ok(c, toPublicUser({ ...user, name }));
});

accountRoutes.post('/password', async (c) => {
  const user = c.get('user');
  const input = await parseJson(c, passwordChangeSchema);
  await assertPassword(user.password_hash, input.currentPassword);
  await updateUserPassword(c.env.DB, user.id, input.newPassword);
  await deleteUserSessions(c.env.DB, user.id, c.get('sessionId'));
  await audit(c.env.DB, user.id, 'password.changed', '', await hashIp(c.env.IP_SALT, clientIp(c)));
  return ok(c, { changed: true });
});

accountRoutes.post('/sign-out-everywhere', async (c) => {
  const user = c.get('user');
  await deleteUserSessions(c.env.DB, user.id, c.get('sessionId'));
  await audit(c.env.DB, user.id, 'sessions.revoked');
  return ok(c, { revoked: true });
});

accountRoutes.delete('/', async (c) => {
  const user = c.get('user');
  const { password } = await parseJson(c, deleteSchema);
  await assertPassword(user.password_hash, password);
  await deleteUser(c.env.DB, user.id); // cascades to sessions, forms, submissions, keys, audit log
  clearSessionCookie(c);
  console.log('account_deleted', { userId: user.id });
  return ok(c, { deleted: true });
});

/** GDPR-style export of everything we hold about the account, streamed as JSON. */
accountRoutes.get('/export', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const encoder = new TextEncoder();
  await audit(db, user.id, 'account.exported');
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const forms = await listForms(db, user.id);
        controller.enqueue(encoder.encode(`{"exportedAt":${Date.now()},"user":${JSON.stringify(toPublicUser(user))},"forms":[`));
        for (const [i, form] of forms.entries()) {
          const { webhookSecret: _secret, ...dto } = toFormDTO(form);
          controller.enqueue(encoder.encode(`${i ? ',' : ''}{"form":${JSON.stringify(dto)},"submissions":[`));
          let first = true;
          for (const spam of [false, true]) {
            for await (const row of iterateSubmissions(db, form.id, spam)) {
              controller.enqueue(encoder.encode((first ? '' : ',') + JSON.stringify(toSubmissionDTO(row))));
              first = false;
            }
          }
          controller.enqueue(encoder.encode(']}'));
        }
        controller.enqueue(encoder.encode(`],"auditLog":${JSON.stringify(await listAudit(db, user.id, 1000))}}`));
        controller.close();
      } catch (err) {
        console.error('account_export_failed', { userId: user.id, error: err instanceof Error ? err.message : String(err) });
        controller.error(err);
      }
    },
  });
  return new Response(body, {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="account-export.json"', 'Cache-Control': 'no-store' },
  });
});

accountRoutes.get('/audit', async (c) => ok(c, await listAudit(c.env.DB, c.get('user').id, 100)));

accountRoutes.get('/api-keys', async (c) => ok(c, (await listApiKeys(c.env.DB, c.get('user').id)).map(toApiKeyDTO)));

accountRoutes.post('/api-keys', async (c) => {
  const user = c.get('user');
  const plan = getPlan(user.plan);
  if (!plan.apiAccess) return fail(c, 402, 'upgrade_required', 'API keys are part of the Business plan.');
  const { name } = await parseJson(c, apiKeySchema);
  if ((await listApiKeys(c.env.DB, user.id)).length >= MAX_API_KEYS) {
    return fail(c, 400, 'too_many_keys', `You can have up to ${MAX_API_KEYS} API keys. Delete one first.`);
  }
  const { key, row } = await createApiKey(c.env.DB, user.id, name);
  await audit(c.env.DB, user.id, 'api_key.created', `${row.prefix}… ${row.name}`);
  return ok(c, { key, apiKey: toApiKeyDTO(row) }, 201);
});

accountRoutes.delete('/api-keys/:keyId', async (c) => {
  const user = c.get('user');
  const removed = await deleteApiKey(c.env.DB, user.id, c.req.param('keyId'));
  if (!removed) throw new HttpError(404, 'not_found', 'API key not found.');
  await audit(c.env.DB, user.id, 'api_key.deleted', c.req.param('keyId'));
  return ok(c, { deleted: true });
});

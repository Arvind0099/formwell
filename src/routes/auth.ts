import { Hono } from 'hono';
import { z } from 'zod';
import { audit } from '../db/audit';
import { createSession, deleteSession, deleteUserSessions } from '../db/sessions';
import { getMonthlyUsage } from '../db/submissions';
import { consumeEmailToken, createEmailToken } from '../db/tokens';
import { createUser, findUserByEmail, findUserById, markEmailVerified, toPublicUser, updateUserPassword, type UserRow } from '../db/users';
import type { AppEnv, Env } from '../env';
import { hashPassword, sha256Hex, verifyPassword } from '../lib/crypto';
import { emailConfigured, resetPasswordMessage, sendEmail, verifyEmailMessage } from '../lib/email';
import { appOrigin, clientIp, fail, hashIp, HttpError, ok } from '../lib/http';
import { getPlan } from '../lib/plans';
import { consumeRateLimit } from '../lib/rateLimit';
import { emailSchema, parseJson, passwordSchema } from '../lib/validate';
import { clearSessionCookie, readSessionToken, requireSession, setSessionCookie } from '../middleware/auth';

const HOUR = 60 * 60 * 1000;
const QUARTER_HOUR = 15 * 60 * 1000;

const signupSchema = z.object({ email: emailSchema, password: passwordSchema, name: z.string().trim().max(80).optional().default('') });
const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(200) });
const tokenSchema = z.object({ token: z.string().min(10).max(100) });
const forgotSchema = z.object({ email: emailSchema });
const resetSchema = z.object({ token: z.string().min(10).max(100), password: passwordSchema });

/** A real hash we verify against when the email is unknown, so timing doesn't reveal which accounts exist. */
let decoyHash: Promise<string> | null = null;
function getDecoyHash(): Promise<string> {
  decoyHash ??= hashPassword('decoy-password-for-timing');
  return decoyHash;
}

export async function limitOrThrow(db: D1Database, key: string, limit: number, windowMs: number): Promise<void> {
  const result = await consumeRateLimit(db, key, limit, windowMs);
  if (!result.allowed) throw new HttpError(429, 'rate_limited', 'Too many attempts. Please wait a few minutes and try again.');
}

export async function sendVerification(env: Env, user: UserRow, origin: string): Promise<boolean> {
  if (!emailConfigured(env)) return false;
  const token = await createEmailToken(env.DB, user.id, 'verify');
  const result = await sendEmail(env, verifyEmailMessage(env.APP_NAME, user.email, `${origin}/app/#/verify?token=${encodeURIComponent(token)}`));
  return result.sent;
}

export async function accountSummary(db: D1Database, user: UserRow) {
  const plan = getPlan(user.plan);
  return { user: toPublicUser(user), plan, usage: { used: await getMonthlyUsage(db, user.id), limit: plan.monthlySubmissions } };
}

export const authRoutes = new Hono<AppEnv>();

authRoutes.post('/signup', async (c) => {
  const ipHash = await hashIp(c.env.IP_SALT, clientIp(c));
  await limitOrThrow(c.env.DB, `signup:${ipHash ?? 'none'}`, 5, HOUR);
  const input = await parseJson(c, signupSchema);
  const user = await createUser(c.env.DB, input);
  if (!user) return fail(c, 409, 'email_taken', 'An account with this email already exists. Try signing in.');
  const session = await createSession(c.env.DB, user.id, { ipHash, userAgent: c.req.header('user-agent') ?? null });
  setSessionCookie(c, session.token, session.expiresAt);
  await audit(c.env.DB, user.id, 'account.created', '', ipHash);
  c.executionCtx.waitUntil(sendVerification(c.env, user, appOrigin(c)));
  return ok(c, await accountSummary(c.env.DB, user), 201);
});

authRoutes.post('/login', async (c) => {
  const ipHash = await hashIp(c.env.IP_SALT, clientIp(c));
  const input = await parseJson(c, loginSchema);
  await limitOrThrow(c.env.DB, `login-ip:${ipHash ?? 'none'}`, 30, QUARTER_HOUR);
  await limitOrThrow(c.env.DB, `login-email:${await sha256Hex(input.email)}`, 10, QUARTER_HOUR);
  const user = await findUserByEmail(c.env.DB, input.email);
  const valid = await verifyPassword(input.password, user?.password_hash ?? (await getDecoyHash()));
  if (!user || !valid) {
    if (user) await audit(c.env.DB, user.id, 'login.failed', '', ipHash);
    return fail(c, 401, 'invalid_credentials', 'Email or password is incorrect.');
  }
  const session = await createSession(c.env.DB, user.id, { ipHash, userAgent: c.req.header('user-agent') ?? null });
  setSessionCookie(c, session.token, session.expiresAt);
  await audit(c.env.DB, user.id, 'login', '', ipHash);
  return ok(c, await accountSummary(c.env.DB, user));
});

authRoutes.post('/logout', async (c) => {
  const token = readSessionToken(c);
  if (token) await deleteSession(c.env.DB, await sha256Hex(token));
  clearSessionCookie(c);
  return ok(c, { signedOut: true });
});

authRoutes.get('/me', requireSession, async (c) => ok(c, await accountSummary(c.env.DB, c.get('user'))));

authRoutes.post('/verify-email', async (c) => {
  const { token } = await parseJson(c, tokenSchema);
  const userId = await consumeEmailToken(c.env.DB, token, 'verify');
  if (!userId) return fail(c, 400, 'invalid_token', 'This link is invalid or has expired. Request a new one from the dashboard.');
  await markEmailVerified(c.env.DB, userId);
  await audit(c.env.DB, userId, 'email.verified');
  return ok(c, { verified: true });
});

authRoutes.post('/resend-verification', requireSession, async (c) => {
  const user = c.get('user');
  if (user.email_verified_at) return ok(c, { sent: false, alreadyVerified: true });
  if (!emailConfigured(c.env)) return fail(c, 503, 'email_unavailable', 'Email delivery is not configured on this server yet.');
  await limitOrThrow(c.env.DB, `verify-resend:${user.id}`, 3, HOUR);
  const sent = await sendVerification(c.env, user, appOrigin(c));
  if (!sent) return fail(c, 502, 'email_failed', 'We could not send the email. Please try again later.');
  return ok(c, { sent: true });
});

authRoutes.post('/forgot-password', async (c) => {
  const ipHash = await hashIp(c.env.IP_SALT, clientIp(c));
  await limitOrThrow(c.env.DB, `forgot:${ipHash ?? 'none'}`, 5, HOUR);
  const { email } = await parseJson(c, forgotSchema);
  const user = await findUserByEmail(c.env.DB, email);
  if (user && emailConfigured(c.env)) {
    const token = await createEmailToken(c.env.DB, user.id, 'reset');
    const url = `${appOrigin(c)}/app/#/reset?token=${encodeURIComponent(token)}`;
    c.executionCtx.waitUntil(sendEmail(c.env, resetPasswordMessage(c.env.APP_NAME, user.email, url)));
    await audit(c.env.DB, user.id, 'password.reset_requested', '', ipHash);
  }
  // Same answer whether or not the account exists.
  return ok(c, { sent: true });
});

authRoutes.post('/reset-password', async (c) => {
  const { token, password } = await parseJson(c, resetSchema);
  const userId = await consumeEmailToken(c.env.DB, token, 'reset');
  const user = userId ? await findUserById(c.env.DB, userId) : null;
  if (!user) return fail(c, 400, 'invalid_token', 'This reset link is invalid or has expired.');
  await updateUserPassword(c.env.DB, user.id, password);
  await deleteUserSessions(c.env.DB, user.id);
  await markEmailVerified(c.env.DB, user.id); // they proved they own the inbox
  await audit(c.env.DB, user.id, 'password.reset', '', await hashIp(c.env.IP_SALT, clientIp(c)));
  return ok(c, { reset: true });
});

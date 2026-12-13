import type { SubmissionData } from '../db/submissions';
import type { Env } from '../env';
import { escapeHtml } from './http';

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const SEND_TIMEOUT_MS = 10_000;
const SIMPLE_EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export function emailConfigured(env: Pick<Env, 'RESEND_API_KEY' | 'EMAIL_FROM'>): boolean {
  return Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);
}

/** Sends through Resend. Returns a result instead of throwing so callers in waitUntil never crash. */
export async function sendEmail(
  env: Pick<Env, 'RESEND_API_KEY' | 'EMAIL_FROM'>,
  message: EmailMessage,
  fetchImpl: typeof fetch = fetch,
): Promise<{ sent: boolean; error?: string }> {
  if (!emailConfigured(env)) return { sent: false, error: 'email_not_configured' };
  try {
    const response = await fetchImpl(RESEND_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      console.error('email_send_failed', { status: response.status, detail });
      return { sent: false, error: `provider_${response.status}` };
    }
    return { sent: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error('email_send_error', { error });
    return { sent: false, error };
  }
}

function layout(appName: string, title: string, bodyHtml: string): string {
  return `<!doctype html><html><body style="margin:0;background:#f4f2fb;font-family:Inter,Segoe UI,Arial,sans-serif;color:#1d1a2b">
<div style="max-width:560px;margin:0 auto;padding:32px 20px">
<div style="font-weight:800;font-size:18px;margin-bottom:18px;color:#5b3df5">${escapeHtml(appName)}</div>
<div style="background:#fff;border-radius:16px;padding:28px;border:1px solid #e6e1f5">
<h1 style="font-size:20px;margin:0 0 14px">${escapeHtml(title)}</h1>${bodyHtml}</div>
<p style="font-size:12px;color:#8a84a3;margin-top:18px">You received this because of your ${escapeHtml(appName)} account.</p>
</div></body></html>`;
}

function button(url: string, label: string): string {
  return `<p style="margin:22px 0"><a href="${escapeHtml(url)}" style="background:#5b3df5;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:700;display:inline-block">${escapeHtml(label)}</a></p>
<p style="font-size:12px;color:#8a84a3;word-break:break-all">Or paste this link into your browser: ${escapeHtml(url)}</p>`;
}

export function verifyEmailMessage(appName: string, to: string, url: string): EmailMessage {
  return {
    to,
    subject: `Confirm your email for ${appName}`,
    html: layout(appName, 'Confirm your email', `<p>Confirm this address to start receiving submission alerts.</p>${button(url, 'Confirm email')}<p style="font-size:13px;color:#8a84a3">The link expires in 3 days.</p>`),
    text: `Confirm your email for ${appName}: ${url}\nThe link expires in 3 days.`,
  };
}

export function resetPasswordMessage(appName: string, to: string, url: string): EmailMessage {
  return {
    to,
    subject: `Reset your ${appName} password`,
    html: layout(appName, 'Reset your password', `<p>Someone asked to reset the password for this account. If it was not you, ignore this email.</p>${button(url, 'Choose a new password')}<p style="font-size:13px;color:#8a84a3">The link expires in 1 hour.</p>`),
    text: `Reset your ${appName} password: ${url}\nThe link expires in 1 hour. If you did not ask for this, ignore this email.`,
  };
}

export function submissionMessage(
  appName: string,
  to: string,
  input: { formName: string; subject: string | null; data: SubmissionData; dashboardUrl: string },
): EmailMessage {
  const entries = Object.entries(input.data);
  const rows = entries
    .map(([k, v]) => `<tr><td style="padding:8px 10px;border-bottom:1px solid #eee;font-weight:700;vertical-align:top;white-space:nowrap">${escapeHtml(k)}</td><td style="padding:8px 10px;border-bottom:1px solid #eee;white-space:pre-wrap">${escapeHtml(v)}</td></tr>`)
    .join('');
  const replyField = entries.find(([k, v]) => /^(e-?mail|_replyto|reply_?to)$/i.test(k) && SIMPLE_EMAIL.test(v.trim()));
  const subject = (input.subject ?? `New submission: ${input.formName}`).replace(/[\r\n]+/g, ' ').slice(0, 200);
  return {
    to,
    subject,
    replyTo: replyField?.[1].trim(),
    html: layout(appName, `New submission on “${input.formName}”`, `<table style="width:100%;border-collapse:collapse;font-size:14px">${rows}</table>${button(input.dashboardUrl, 'Open in dashboard')}`),
    text: `New submission on "${input.formName}"\n\n${entries.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nOpen in dashboard: ${input.dashboardUrl}`,
  };
}

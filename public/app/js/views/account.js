// Account: profile, password, API keys, sessions, data export, audit log, deletion.
import { api } from '../api.js';
import { busy, codeBlock, dialog, field, fmt, h, pageHead, pill, toast } from '../dom.js';
import { page, upsell } from './shared.js';

const AUDIT_LABELS = {
  'account.created': 'Account created', login: 'Signed in', 'login.failed': 'Failed sign-in attempt', 'password.changed': 'Password changed',
  'password.reset': 'Password reset', 'password.reset_requested': 'Password reset requested', 'email.verified': 'Email confirmed',
  'sessions.revoked': 'Signed out other devices', 'form.created': 'Form created', 'form.updated': 'Form updated', 'form.deleted': 'Form deleted',
  'form.webhook_secret_rotated': 'Webhook secret rotated', 'submissions.deleted': 'Submissions deleted', 'submissions.exported': 'Submissions exported',
  'api_key.created': 'API key created', 'api_key.deleted': 'API key deleted', 'billing.updated': 'Plan changed', 'account.exported': 'Account data exported',
};

function profilePanel(ctx) {
  const { user } = ctx.state.me;
  const name = h('input', { class: 'input', value: user.name, maxlength: '80', autocomplete: 'name' });
  const save = h('button', { class: 'btn glow', type: 'button' }, 'Save');
  save.addEventListener('click', () => busy(save, async () => {
    await api('/account', { method: 'PATCH', body: { name: name.value } });
    await ctx.refreshMe();
    toast('Profile saved.');
  }));
  const resend = user.emailVerified ? null : h('button', { class: 'btn ghost sm', type: 'button' }, 'Send confirmation email');
  resend?.addEventListener('click', () => busy(resend, async () => { await api('/auth/resend-verification', { method: 'POST' }); toast(`Sent to ${user.email}.`); }));
  return h('section', { class: 'panel' }, h('h2', null, 'Profile'),
    field('Name', name),
    h('div', { class: 'fld' }, h('span', null, 'Email'), h('div', { class: 'toolbar' }, h('span', null, user.email), user.emailVerified ? pill('✓ Confirmed', 'good') : pill('Not confirmed', 'warn'), resend)),
    save);
}

function passwordPanel() {
  const current = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', required: true });
  const next = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', required: true, minlength: '10' });
  const save = h('button', { class: 'btn ghost', type: 'submit' }, 'Change password');
  const form = h('form', { class: 'panel', novalidate: true }, h('h2', null, 'Password'),
    h('p', { class: 'muted' }, 'Changing it signs you out on every other device.'),
    field('Current password', current), field('New password', next, 'At least 10 characters.'), save);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    busy(save, async () => {
      await api('/account/password', { method: 'POST', body: { currentPassword: current.value, newPassword: next.value } });
      form.reset();
      toast('Password changed.');
    });
  });
  return form;
}

async function apiKeysPanel(ctx) {
  const { plan } = ctx.state.me;
  if (!plan.apiAccess) return h('section', { class: 'panel' }, h('h2', null, 'API keys'), h('p', { class: 'muted' }, 'Read your forms and submissions from your own code.'), upsell('API access', 'Business'));
  const keys = await api('/account/api-keys');
  const create = h('button', { class: 'btn glow', type: 'button' }, '+ New API key');
  create.addEventListener('click', async () => {
    const name = await dialog({ title: 'New API key', message: 'Name it after where it will be used.', confirmLabel: 'Create key', input: { label: 'Key name', placeholder: 'Zapier' } });
    if (!name) return;
    try {
      const { key } = await api('/account/api-keys', { method: 'POST', body: { name } });
      await dialog({ title: 'Copy your key now', message: 'For your security we only show it once.', confirmLabel: 'I’ve saved it', body: codeBlock(key) });
      ctx.reload();
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  const rows = keys.map((k) => {
    const del = h('button', { class: 'btn danger sm', type: 'button' }, 'Revoke');
    del.addEventListener('click', async () => {
      if (!(await dialog({ title: `Revoke “${k.name}”?`, message: 'Apps using this key will stop working immediately.', confirmLabel: 'Revoke', danger: true }))) return;
      busy(del, async () => { await api(`/account/api-keys/${k.id}`, { method: 'DELETE' }); toast('Key revoked.'); ctx.reload(); });
    });
    return h('tr', null, h('td', null, h('b', null, k.name)), h('td', null, h('code', null, `${k.prefix}…`)), h('td', { class: 'hide-sm' }, k.lastUsedAt ? fmt.ago(k.lastUsedAt) : 'Never used'), h('td', null, del));
  });
  return h('section', { class: 'panel' }, h('h2', null, 'API keys'),
    h('p', { class: 'muted' }, 'Send as Authorization: Bearer <key>. See the docs for endpoints.'),
    rows.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Key'), h('th', { class: 'hide-sm' }, 'Last used'), h('th', null, ''))), h('tbody', null, rows)) : null,
    h('div', { style: 'margin-top:12px' }, create));
}

function securityPanel() {
  const signOut = h('button', { class: 'btn ghost', type: 'button' }, 'Sign out other devices');
  signOut.addEventListener('click', () => busy(signOut, async () => { await api('/account/sign-out-everywhere', { method: 'POST' }); toast('Other devices signed out.'); }));
  return h('section', { class: 'panel' }, h('h2', null, 'Sessions & data'),
    h('p', { class: 'muted' }, 'Download everything we store about your account as JSON: profile, forms, every submission and your audit log.'),
    h('div', { class: 'toolbar' }, h('a', { class: 'btn ghost', href: '/api/account/export' }, '⤓ Export all my data'), signOut));
}

async function auditPanel() {
  const events = await api('/account/audit');
  return h('section', { class: 'panel' }, h('h2', null, 'Audit log'), h('p', { class: 'muted' }, 'The last 100 security-relevant events on your account.'),
    events.length === 0 ? h('p', { class: 'muted' }, 'No events yet.') : h('div', { style: 'max-height:340px;overflow:auto' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, h('th', null, 'Event'), h('th', { class: 'hide-sm' }, 'Detail'), h('th', null, 'When'))),
      h('tbody', null, events.map((e) => h('tr', null, h('td', null, AUDIT_LABELS[e.action] ?? e.action), h('td', { class: 'hide-sm muted' }, e.detail), h('td', { class: 'nowrap', title: fmt.date(e.createdAt) }, fmt.ago(e.createdAt))))))));
}

function deletePanel() {
  const del = h('button', { class: 'btn danger', type: 'button' }, 'Delete my account');
  del.addEventListener('click', async () => {
    const password = await dialog({ title: 'Delete your account?', message: 'This permanently deletes your account, every form and every submission. It cannot be undone. Cancel any paid subscription in the billing portal first.', confirmLabel: 'Delete everything', danger: true, input: { label: 'Enter your password to confirm', type: 'password', autocomplete: 'current-password' } });
    if (!password) return;
    busy(del, async () => {
      await api('/account', { method: 'DELETE', body: { password } });
      location.assign('/');
    });
  });
  return h('section', { class: 'panel danger-zone' }, h('h2', null, 'Delete account'), h('p', { class: 'muted' }, 'Removes all of your data from our database.'), del);
}

export async function accountView(ctx) {
  const [keys, audit] = await Promise.all([apiKeysPanel(ctx), auditPanel()]);
  return page('Account', pageHead('Account', 'Your profile, security and data.'),
    h('div', { class: 'grid2' }, profilePanel(ctx), passwordPanel()),
    keys, securityPanel(), audit, deletePanel());
}

// Pieces shared by several views.
import { api } from '../api.js';
import { busy, dialog, field, h, toast } from '../dom.js';

export function page(title, ...children) {
  const el = h('div', { class: 'page' }, ...children);
  el.dataset.title = title;
  return el;
}

/** Asks for a name and creates a form; respects plan limits by surfacing the API error. */
export async function createFormFlow(ctx) {
  const name = await dialog({ title: 'New form', message: 'Give it a name you will recognise, like "Contact page" or "Newsletter".', confirmLabel: 'Create form', input: { label: 'Form name', placeholder: 'Contact page' } });
  if (!name) return;
  try {
    const form = await api('/forms', { method: 'POST', body: { name: name.trim() } });
    toast('Form created — here is how to connect it.');
    ctx.navigate(`/forms/${form.id}?tab=setup`);
  } catch (err) {
    toast(err.message, 'err');
    if (err.code === 'upgrade_required') ctx.navigate('/billing');
  }
}

export function verifyBanner(ctx, me, emailEnabled) {
  if (me.user.emailVerified || !emailEnabled) return null;
  const button = h('button', { class: 'btn ghost sm', type: 'button' }, 'Resend email');
  button.addEventListener('click', () => busy(button, async () => {
    await api('/auth/resend-verification', { method: 'POST' });
    toast(`Confirmation email sent to ${me.user.email}.`);
  }));
  return h('div', { class: 'banner' }, h('span', null, '✉ Confirm your email address to start getting submission alerts.'), button);
}

export function quotaBanner(me) {
  const { used, limit } = me.usage;
  if (used < limit * 0.8 || me.plan.id === 'business') return null;
  const text = used >= limit
    ? `You've used all ${limit.toLocaleString()} submissions this month. New posts are being refused until you upgrade or the month resets.`
    : `You've used ${Math.round((used / limit) * 100)}% of this month's submissions.`;
  return h('div', { class: 'banner warn' }, h('span', null, `⚠ ${text}`), h('a', { class: 'btn glow sm', href: '#/billing' }, 'Upgrade'));
}

export function upsell(feature, planName = 'Pro') {
  return h('div', { class: 'upsell' }, h('span', null, `🔒 ${feature}: included in the ${planName} plan.`), h('a', { class: 'btn glow sm', href: '#/billing' }, `Upgrade to ${planName}`));
}

export function passwordField(label = 'Password', name = 'password', autocomplete = 'current-password') {
  return field(label, h('input', { class: 'input', name, type: 'password', autocomplete, required: true }));
}

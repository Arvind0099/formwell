// Plan & billing: current plan, usage, upgrade via hosted checkout, manage via customer portal.
import { api } from '../api.js';
import { fmt, h, meter, pageHead, pill, safeUrl } from '../dom.js';
import { page } from './shared.js';

const STATUS_LABEL = { active: 'Active', on_trial: 'Trial', past_due: 'Payment overdue', cancelled: 'Cancelled — ends at period end', expired: 'Expired', paused: 'Paused', unpaid: 'Unpaid' };

function features(plan) {
  return [
    `${fmt.num(plan.monthlySubmissions)} submissions / month`,
    plan.maxForms === null ? 'Unlimited forms' : `${plan.maxForms} forms`,
    plan.retentionDays === null ? 'Unlimited history' : plan.retentionDays >= 365 ? '1-year history' : `${plan.retentionDays}-day history`,
    'Email alerts, CSV & JSON export',
    plan.aiSpamFilter ? 'AI spam filter' : 'Honeypot + rule-based spam filter',
    plan.webhooks ? 'Signed webhooks' : null,
    plan.apiAccess ? 'REST API & API keys' : null,
  ].filter(Boolean);
}

function planCard(plan, data) {
  const isCurrent = plan.id === data.currentPlan.id;
  const checkout = safeUrl(data.checkout[plan.id] ?? '');
  const portal = safeUrl(data.portalUrl ?? '');
  let action;
  if (isCurrent) action = h('button', { class: 'btn ghost', type: 'button', disabled: true }, 'Your current plan');
  else if (plan.id === 'free') action = portal ? h('a', { class: 'btn ghost', href: portal, target: '_blank', rel: 'noopener' }, 'Downgrade in billing portal ↗') : null;
  else if (data.currentPlan.id !== 'free' && portal) action = h('a', { class: 'btn ghost', href: portal, target: '_blank', rel: 'noopener' }, 'Change plan in portal ↗');
  else if (checkout) action = h('a', { class: 'btn glow', href: checkout, target: '_blank', rel: 'noopener' }, `Upgrade to ${plan.name} →`);
  else action = h('button', { class: 'btn ghost', type: 'button', disabled: true, title: 'The site owner has not connected payments yet.' }, 'Checkout coming soon');
  return h('article', { class: `price card${plan.id === 'pro' ? ' featured glow-border' : ''}` },
    h('h3', null, plan.name, ' ', isCurrent ? pill('Current', 'good') : null),
    h('div', { class: 'amount' }, `$${plan.priceMonthly}`, h('small', null, ' /month')),
    h('ul', null, features(plan).map((f) => h('li', null, f))),
    action);
}

export async function billingView(ctx) {
  const [data] = await Promise.all([api('/billing'), ctx.refreshMe()]);
  const { usage } = ctx.state.me;
  const portal = safeUrl(data.portalUrl ?? '');
  const refresh = h('button', { class: 'btn ghost sm', type: 'button', onClick: () => ctx.reload() }, '↻ Refresh');
  return page('Plan & billing',
    pageHead('Plan & billing', 'Upgrades take effect within a minute of payment.', refresh),
    h('div', { class: 'tiles' },
      h('div', { class: 'tile' }, h('span', { class: 'k' }, 'Current plan'), h('span', { class: 'v' }, data.currentPlan.name),
        data.status ? h('span', { class: 'small muted' }, STATUS_LABEL[data.status] ?? data.status) : null),
      h('div', { class: 'tile' }, h('span', { class: 'k' }, 'Used this month'), h('span', { class: 'v' }, fmt.num(usage.used), h('small', null, ` / ${fmt.num(usage.limit)}`)), meter(usage.used, usage.limit)),
      h('div', { class: 'tile' }, h('span', { class: 'k' }, data.status === 'cancelled' ? 'Ends' : 'Renews'), h('span', { class: 'v', style: 'font-size:1.2rem' }, data.renewsAt ? new Date(data.renewsAt).toLocaleDateString() : '—')),
      h('div', { class: 'tile' }, h('span', { class: 'k' }, 'Invoices & payment method'),
        portal ? h('a', { class: 'btn ghost sm', href: portal, target: '_blank', rel: 'noopener' }, 'Open billing portal ↗') : h('span', { class: 'small muted' }, 'Available after your first purchase.'))),
    h('div', { class: 'price-grid' }, data.plans.map((p) => planCard(p, data))),
    h('p', { class: 'small muted', style: 'text-align:center' }, 'Payments are processed securely by our merchant of record, which also handles sales tax and VAT. Cancel any time.'));
}

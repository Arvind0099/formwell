// Forms list.
import { api } from '../api.js';
import { emptyState, endpointBox, fmt, h, pageHead, pill } from '../dom.js';
import { createFormFlow, page } from './shared.js';

function formCard(form) {
  return h('article', { class: 'form-card' },
    h('div', { class: 'head' }, h('h3', null, h('a', { href: `#/forms/${form.id}` }, form.name)),
      form.enabled ? pill('● Active', 'good') : pill('Paused', 'warn')),
    endpointBox(form.endpoint),
    h('div', { class: 'meta' },
      h('span', null, `${fmt.num(form.submissionCount)} submissions`),
      h('span', null, `Last: ${fmt.ago(form.lastSubmissionAt)}`),
      form.webhookUrl ? h('span', null, '↯ Webhook') : null,
      form.aiSpamFilter ? h('span', null, '🛡 AI filter') : null),
    h('div', { class: 'toolbar' }, h('a', { class: 'btn ghost sm', href: `#/forms/${form.id}` }, 'Open inbox'), h('a', { class: 'btn ghost sm', href: `#/forms/${form.id}?tab=settings` }, 'Settings')));
}

export async function formsView(ctx) {
  const forms = await api('/forms');
  const plan = ctx.state.me.plan;
  const newForm = h('button', { class: 'btn glow', type: 'button', onClick: () => createFormFlow(ctx) }, '+ New form');
  const limitNote = plan.maxForms === null ? 'Unlimited forms on your plan.' : `${forms.length} of ${plan.maxForms} forms used on the ${plan.name} plan.`;
  return page('Forms',
    pageHead('Forms', limitNote, newForm),
    forms.length === 0
      ? emptyState('✉', 'No forms yet', 'Create a form to get an endpoint URL. Paste it into any HTML form and submissions appear here.', newForm)
      : h('div', { class: 'form-cards' }, forms.map(formCard)));
}

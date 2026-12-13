// Overview: usage, 30-day chart and the latest submissions across all forms.
import { api } from '../api.js';
import { dailyChart } from '../chart.js';
import { emptyState, fmt, h, meter, pageHead } from '../dom.js';
import { createFormFlow, page, quotaBanner, verifyBanner } from './shared.js';

function tile(label, value, extra) {
  return h('div', { class: 'tile' }, h('span', { class: 'k' }, label), h('span', { class: 'v' }, value), extra);
}

function summarize(data) {
  return Object.entries(data).slice(0, 2).map(([k, v]) => `${k}: ${v}`).join(' · ') || '(empty)';
}

function recentPanel(recent) {
  return h('section', { class: 'panel' },
    h('h2', null, 'Latest submissions'), h('p', { class: 'muted' }, 'Newest first, across all your forms.'),
    recent.length === 0
      ? h('p', { class: 'muted' }, 'Nothing yet. Send a test from a form’s Setup tab.')
      : h('div', { class: 'list' }, recent.map((s) => h('a', { class: 'list-row', href: `#/forms/${s.formId}` },
        h('span', { class: 'grow' }, h('b', null, summarize(s.data)), h('span', null, s.formName)),
        h('span', { class: 'muted small nowrap' }, fmt.ago(s.createdAt))))));
}

export async function overviewView(ctx) {
  const data = await api('/overview');
  ctx.setMe({ user: data.user, plan: data.plan, usage: data.usage });
  const me = ctx.state.me;
  const name = me.user.name ? `, ${me.user.name.split(' ')[0]}` : '';
  const newForm = h('button', { class: 'btn glow', type: 'button', onClick: () => createFormFlow(ctx) }, '+ New form');

  if (data.totals.forms === 0) {
    return page('Overview', pageHead(`Welcome${name}`, 'Let’s get your first form live — it takes about a minute.'),
      verifyBanner(ctx, me, data.emailEnabled),
      emptyState('✉', 'Create your first form', 'You will get an endpoint URL to paste into your form’s action attribute. Submissions show up here instantly.', newForm));
  }

  const { used, limit } = data.usage;
  return page('Overview',
    pageHead(`Welcome back${name}`, 'Here’s what your forms have been up to.', newForm),
    verifyBanner(ctx, me, data.emailEnabled),
    quotaBanner(me),
    h('div', { class: 'tiles' },
      tile('This month', h('span', null, fmt.num(used), h('small', null, ` / ${fmt.num(limit)}`)), meter(used, limit)),
      tile('Active forms', h('span', null, fmt.num(data.totals.activeForms), h('small', null, ` of ${data.totals.forms}`))),
      tile('Stored submissions', fmt.num(data.totals.submissions)),
      tile('Plan', data.plan.name, data.plan.id !== 'business' ? h('a', { href: '#/billing', class: 'small' }, 'See upgrades →') : null)),
    h('div', { class: 'grid2' },
      h('section', { class: 'panel' }, h('h2', null, 'Submissions per day'), h('p', { class: 'muted' }, `Accepted submissions over the last ${data.series.days} days (spam excluded).`),
        dailyChart(data.series.points, data.series.days)),
      recentPanel(data.recent)));
}

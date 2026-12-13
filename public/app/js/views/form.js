// Single form: header + tabs (Submissions, Setup, Settings, Integrations).
import { api } from '../api.js';
import { endpointBox, h, pageHead, pill } from '../dom.js';
import { integrationsTab, settingsTab } from './formSettings.js';
import { setupTab } from './formSetup.js';
import { submissionsTab } from './formSubmissions.js';
import { page } from './shared.js';

const TABS = [
  { key: 'inbox', label: 'Submissions', render: submissionsTab },
  { key: 'setup', label: 'Setup', render: setupTab },
  { key: 'settings', label: 'Settings', render: settingsTab },
  { key: 'integrations', label: 'Integrations', render: integrationsTab },
];

export async function formView(ctx) {
  const form = await api(`/forms/${ctx.params.formId}`);
  const active = TABS.find((t) => t.key === ctx.query.get('tab')) ?? TABS[0];
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Form sections' },
    TABS.map((t) => h('button', {
      type: 'button', role: 'tab', id: `tab-${t.key}`, 'aria-selected': String(t === active), 'aria-controls': 'tabpanel',
      onClick: () => ctx.navigate(`/forms/${form.id}?tab=${t.key}`),
    }, t.label)));
  const panel = h('div', { role: 'tabpanel', id: 'tabpanel', 'aria-labelledby': `tab-${active.key}` });
  panel.append(await active.render({ ...ctx, form }));
  return page(form.name,
    h('a', { class: 'crumb', href: '#/forms' }, '← All forms'),
    pageHead(form.name, null, form.enabled ? pill('● Accepting submissions', 'good') : pill('Paused — submissions are refused', 'warn')),
    endpointBox(form.endpoint),
    tabs,
    panel);
}

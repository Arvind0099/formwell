// Settings and Integrations tabs for one form.
import { api } from '../api.js';
import { busy, codeBlock, copyText, dialog, field, h, toast, toggleRow } from '../dom.js';
import { upsell } from './shared.js';

function generalPanel(ctx) {
  const { form } = ctx;
  const { plan, user } = ctx.state.me;
  const name = h('input', { class: 'input', value: form.name, maxlength: '80', required: true });
  const redirect = h('input', { class: 'input', type: 'url', value: form.redirectUrl ?? '', placeholder: 'https://your-site.com/thanks' });
  const origins = h('textarea', { class: 'input', rows: '2', placeholder: 'example.com, *.example.com', style: 'padding:10px 14px' }, form.allowedOrigins.join(', '));
  const enabled = toggleRow('Accept submissions', 'Turn off to pause the form without deleting it.', { checked: form.enabled });
  const notify = toggleRow('Email me each submission', user.emailVerified ? `Alerts go to ${user.email}.` : 'Confirm your email address first (see Overview).', { checked: form.notifyEmail });
  const ai = toggleRow('AI spam filter', plan.aiSpamFilter ? 'Runs a language-model check on messages the basic rules let through.' : 'Pro feature — upgrade to enable.', { checked: form.aiSpamFilter, disabled: !plan.aiSpamFilter && !form.aiSpamFilter });
  const save = h('button', { class: 'btn glow', type: 'submit' }, 'Save changes');
  const checked = (row) => row.querySelector('input').checked;

  const formEl = h('form', { class: 'panel', novalidate: true },
    h('h2', null, 'General'), h('p', { class: 'muted' }, 'How this form behaves.'),
    field('Form name', name),
    field('Redirect after submit', redirect, 'Leave empty to use the hosted thank-you page. A _next field in the form overrides this.'),
    field('Allowed domains', origins, 'Only accept posts from these sites. Leave empty to accept from anywhere. Use *.example.com for subdomains.'),
    enabled, notify, ai,
    h('div', { class: 'formbtns' }, save));
  formEl.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!formEl.reportValidity()) return;
    busy(save, async () => {
      const patch = { name: name.value.trim(), redirectUrl: redirect.value.trim(), allowedOrigins: origins.value, enabled: checked(enabled), notifyEmail: checked(notify) };
      if (checked(ai) !== form.aiSpamFilter) patch.aiSpamFilter = checked(ai); // send only real changes, so a downgraded plan can still save
      await api(`/forms/${form.id}`, { method: 'PATCH', body: patch });
      toast('Settings saved.');
      ctx.reload();
    });
  });
  return formEl;
}

function turnstilePanel(ctx) {
  const { form } = ctx;
  const secret = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: form.turnstileEnabled ? 'Saved — paste a new key to replace it' : '0x4AAAAAAA…' });
  const save = h('button', { class: 'btn ghost', type: 'button' }, form.turnstileEnabled ? 'Replace key' : 'Enable Turnstile');
  save.addEventListener('click', () => {
    if (!secret.value.trim()) { secret.focus(); return; }
    busy(save, async () => {
      await api(`/forms/${form.id}`, { method: 'PATCH', body: { turnstileSecret: secret.value.trim() } });
      toast('Turnstile enabled. Add the widget to your page so visitors can pass it.');
      ctx.reload();
    });
  });
  const remove = form.turnstileEnabled ? h('button', { class: 'btn danger sm', type: 'button' }, 'Turn off Turnstile') : null;
  remove?.addEventListener('click', () => busy(remove, async () => {
    await api(`/forms/${form.id}`, { method: 'PATCH', body: { turnstileSecret: '' } });
    toast('Turnstile turned off.');
    ctx.reload();
  }));
  return h('section', { class: 'panel' }, h('h2', null, 'Cloudflare Turnstile'),
    h('p', { class: 'muted' }, 'A free, privacy-friendly CAPTCHA alternative. Create a widget in your Cloudflare dashboard, add its site key to your page, and paste the secret key here.'),
    field('Secret key', secret), h('div', { class: 'toolbar' }, save, remove));
}

function dangerPanel(ctx) {
  const { form } = ctx;
  const del = h('button', { class: 'btn danger', type: 'button' }, 'Delete this form');
  del.addEventListener('click', async () => {
    const typed = await dialog({ title: 'Delete form?', message: `This permanently deletes “${form.name}” and all of its submissions. Visitors posting to it will get an error.`, confirmLabel: 'Delete forever', danger: true, input: { label: `Type the form name to confirm`, placeholder: form.name, mustEqual: form.name } });
    if (typed === null) return;
    busy(del, async () => {
      await api(`/forms/${form.id}`, { method: 'DELETE' });
      toast('Form deleted.');
      ctx.navigate('/forms');
    });
  });
  return h('section', { class: 'panel danger-zone' }, h('h2', null, 'Danger zone'), h('p', { class: 'muted' }, 'Export your submissions first if you might need them.'), del);
}

export async function settingsTab(ctx) {
  return h('div', { class: 'stack', style: 'margin-top:16px' }, generalPanel(ctx), turnstilePanel(ctx), dangerPanel(ctx));
}

function webhookPanel(ctx) {
  const { form } = ctx;
  const url = h('input', { class: 'input', type: 'url', value: form.webhookUrl ?? '', placeholder: 'https://hooks.example.com/formwell' });
  const save = h('button', { class: 'btn glow', type: 'button' }, 'Save webhook');
  save.addEventListener('click', () => busy(save, async () => {
    await api(`/forms/${form.id}`, { method: 'PATCH', body: { webhookUrl: url.value.trim() } });
    toast(url.value.trim() ? 'Webhook saved.' : 'Webhook removed.');
    ctx.reload();
  }));
  const test = h('button', { class: 'btn ghost', type: 'button', disabled: !form.webhookUrl }, 'Send test event');
  test.addEventListener('click', () => busy(test, async () => {
    const result = await api(`/forms/${form.id}/test-webhook`, { method: 'POST' });
    toast(`Test ${result.summary}`, result.ok ? 'ok' : 'err');
  }));
  const secretText = h('code', null, '•'.repeat(24));
  const reveal = h('button', { class: 'btn ghost sm', type: 'button', onClick: () => { secretText.textContent = form.webhookSecret; reveal.hidden = true; } }, 'Reveal');
  const rotate = h('button', { class: 'btn ghost sm', type: 'button' }, 'Rotate');
  rotate.addEventListener('click', async () => {
    const ok = await dialog({ title: 'Rotate signing secret?', message: 'The old secret stops working immediately. Update your receiver right after.', confirmLabel: 'Rotate' });
    if (ok) busy(rotate, async () => { await api(`/forms/${form.id}/rotate-secret`, { method: 'POST' }); toast('Secret rotated.'); ctx.reload(); });
  });
  return h('section', { class: 'panel' }, h('h2', null, 'Webhook'),
    h('p', { class: 'muted' }, 'We POST every accepted submission as JSON to this URL, signed with HMAC-SHA256, and retry failures up to 3 times.'),
    field('Endpoint URL', url, 'Must be a public https:// address. Leave empty to turn webhooks off.'),
    h('div', { class: 'toolbar' }, save, test),
    h('div', { class: 'fld', style: 'margin-top:16px' }, h('span', null, 'Signing secret'),
      h('div', { class: 'endpoint' }, secretText, reveal,
        h('button', { class: 'btn ghost sm', type: 'button', onClick: () => copyText(form.webhookSecret, 'Secret copied') }, 'Copy'), rotate)),
    h('p', { class: 'small muted' }, 'Verify the X-Formwell-Signature header (t=timestamp,v1=hmac of "t.body"):'),
    codeBlock(`const [t, v1] = header.split(',').map((p) => p.split('=')[1]);
const expected = crypto.createHmac('sha256', SECRET).update(\`\${t}.\${rawBody}\`).digest('hex');
const valid = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1));`));
}

export async function integrationsTab(ctx) {
  const { plan } = ctx.state.me;
  return h('div', { class: 'stack', style: 'margin-top:16px' },
    plan.webhooks ? webhookPanel(ctx) : h('section', { class: 'panel' }, h('h2', null, 'Webhook'),
      h('p', { class: 'muted' }, 'Send every submission to Slack, Zapier, Make, n8n or your own API in real time.'), upsell('Webhooks')),
    h('section', { class: 'panel' }, h('h2', null, 'REST API'),
      h('p', { class: 'muted' }, 'Read forms and submissions from your own code with an API key.'),
      plan.apiAccess ? h('a', { class: 'btn ghost', href: '#/account' }, 'Manage API keys →') : upsell('The REST API', 'Business')));
}

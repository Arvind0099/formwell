// Setup tab: copy-paste snippets for every stack plus a one-click test submission.
import { busy, codeBlock, h, toast } from '../dom.js';

function snippets(url) {
  return {
    HTML: `<form action="${url}" method="POST">
  <input name="name" placeholder="Your name" required>
  <input name="email" type="email" placeholder="you@example.com" required>
  <textarea name="message" placeholder="How can we help?"></textarea>

  <!-- Optional: where to go after sending (must be on your site) -->
  <input type="hidden" name="_next" value="https://your-site.com/thanks">
  <!-- Honeypot: keep it hidden. Bots fill it, people don't. -->
  <input name="_gotcha" tabindex="-1" autocomplete="off" style="display:none">

  <button type="submit">Send</button>
</form>`,
    JavaScript: `const form = document.querySelector('#contact');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const res = await fetch('${url}', {
    method: 'POST',
    headers: { Accept: 'application/json' },
    body: new FormData(form),
  });
  const { ok, error } = await res.json();
  alert(ok ? 'Thanks! Message sent.' : error.message);
});`,
    React: `export function ContactForm() {
  const [status, setStatus] = useState('idle');
  async function onSubmit(event) {
    event.preventDefault();
    setStatus('sending');
    const res = await fetch('${url}', {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new FormData(event.currentTarget),
    });
    setStatus((await res.json()).ok ? 'sent' : 'error');
  }
  return (
    <form onSubmit={onSubmit}>
      <input name="email" type="email" required />
      <textarea name="message" />
      <button disabled={status === 'sending'}>Send</button>
      {status === 'sent' && <p>Thanks!</p>}
    </form>
  );
}`,
    cURL: `curl -X POST '${url}' \\
  -H 'Content-Type: application/json' \\
  -d '{"email":"you@example.com","message":"Hello from curl"}'`,
  };
}

async function sendTest(ctx) {
  const response = await fetch(ctx.form.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ name: 'Formwell test', email: ctx.state.me.user.email, message: 'This is a test submission sent from your dashboard.' }),
  });
  const payload = await response.json().catch(() => null);
  if (!payload?.ok) throw new Error(payload?.error?.message ?? `Test failed (${response.status}).`);
  toast('Test submission received! Opening your inbox…');
  ctx.navigate(`/forms/${ctx.form.id}?tab=inbox`);
}

export async function setupTab(ctx) {
  const all = snippets(ctx.form.endpoint);
  const holder = h('div');
  const seg = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Snippet language' });
  const show = (name) => {
    holder.replaceChildren(codeBlock(all[name]));
    seg.replaceChildren(...Object.keys(all).map((k) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === name), onClick: () => show(k) }, k)));
  };
  show('HTML');
  const testBtn = h('button', { class: 'btn glow', type: 'button' }, 'Send a test submission');
  testBtn.addEventListener('click', () => busy(testBtn, () => sendTest(ctx)));

  return h('div', { class: 'stack', style: 'margin-top:16px' },
    h('section', { class: 'panel' }, h('h2', null, '1 · Paste this into your site'),
      h('p', { class: 'muted' }, 'Every input needs a name attribute. That name becomes the column in your inbox and exports.'),
      seg, h('div', { style: 'margin-top:12px' }, holder)),
    h('section', { class: 'panel' }, h('h2', null, '2 · Check it works'),
      h('p', { class: 'muted' }, 'Sends a sample submission to this form. It counts as 1 submission toward your monthly total.'),
      testBtn),
    h('section', { class: 'panel' }, h('h2', null, 'Good to know'),
      h('ul', { class: 'muted', style: 'margin:0;padding-left:18px;display:grid;gap:6px' },
        h('li', null, 'Add a hidden ', h('code', null, '_gotcha'), ' field. Bots that fill it in are silently dropped.'),
        h('li', null, h('code', null, '_subject'), ' sets the subject of your alert email. ', h('code', null, '_next'), ' sets the redirect after sending.'),
        h('li', null, 'Lock the form to your domain under Settings so other sites can’t post to it.'),
        h('li', null, 'Using AJAX? Send ', h('code', null, 'Accept: application/json'), ' to get JSON back instead of a redirect.'),
        h('li', null, 'Full reference: ', h('a', { href: '/docs', target: '_blank', rel: 'noopener' }, 'Docs ↗')))));
}

// DOM helpers. All text goes through textContent/attributes — never innerHTML — so user data can't inject markup.

const SVG_NS = 'http://www.w3.org/2000/svg';
const PROPERTY_KEYS = new Set(['value', 'checked', 'disabled', 'hidden', 'selected', 'indeterminate']);

function setProp(el, key, value) {
  if (value === null || value === undefined || value === false) return;
  if (key === 'class') el.setAttribute('class', value);
  else if (key === 'dataset') Object.assign(el.dataset, value);
  else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
  else if (PROPERTY_KEYS.has(key)) el[key] = value;
  else el.setAttribute(key, value === true ? '' : String(value));
}

export function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

/** h('a', { href: '#/', class: 'x', onClick }, 'text', childNode) */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) setProp(el, k, v);
  return append(el, children);
}

export function s(tag, props, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  if (props) for (const [k, v] of Object.entries(props)) setProp(el, k, v);
  return append(el, children);
}

/** Only http(s) URLs may become links; anything else (javascript:, data:) is rendered as text. */
export function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

export function toast(message, kind = 'ok') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = h('div', { class: `toast ${kind}` }, message);
  box.append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 6000 : 3500);
}

export async function copyText(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    toast('Copy failed — select the text and copy it manually.', 'err');
  }
}

export function codeBlock(text) {
  return h('div', { class: 'code-wrap', style: 'position:relative' },
    h('pre', { class: 'code' }, text),
    h('button', { class: 'btn ghost sm copy-btn', type: 'button', onClick: () => copyText(text) }, 'Copy'));
}

export function endpointBox(url) {
  return h('div', { class: 'endpoint' }, h('code', { title: url }, url),
    h('button', { class: 'btn ghost sm', type: 'button', onClick: () => copyText(url, 'Endpoint copied') }, 'Copy'));
}

export function pill(text, kind = '') {
  return h('span', { class: `pill ${kind}` }, text);
}

export function loading(text = 'Loading…') {
  return h('div', { class: 'loading' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), text);
}

export function emptyState(icon, title, text, action) {
  return h('div', { class: 'panel empty' }, h('div', { class: 'big', 'aria-hidden': 'true' }, icon), h('h2', null, title), h('p', null, text), action);
}

export function pageHead(title, subtitle, ...actions) {
  return h('div', { class: 'page-head' },
    h('div', null, h('h1', { tabindex: '-1', 'data-focus': '' }, title), subtitle ? h('p', null, subtitle) : null),
    actions.length ? h('div', { class: 'toolbar' }, actions) : null);
}

export function field(label, input, hint) {
  return h('label', { class: 'fld' }, h('span', null, label), input, hint ? h('small', null, hint) : null);
}

export function toggleRow(title, hint, { checked, disabled, name, onChange }) {
  const input = h('input', { type: 'checkbox', role: 'switch', name, checked: Boolean(checked), disabled: Boolean(disabled), onChange });
  return h('label', { class: 'toggle' }, h('span', { class: 'txt' }, h('b', null, title), hint ? h('small', null, hint) : null),
    h('span', { class: 'switch' }, input, h('span', { 'aria-hidden': 'true' })));
}

export function meter(used, limit) {
  const ratio = limit > 0 ? Math.min(1, used / limit) : 0;
  const cls = ratio >= 1 ? 'meter full' : ratio >= 0.8 ? 'meter warn' : 'meter';
  return h('div', { class: cls, role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': String(limit), 'aria-valuenow': String(used), 'aria-label': 'Monthly submissions used' },
    h('i', { style: `width:${(ratio * 100).toFixed(1)}%` }));
}

/** Runs an async action with the button disabled and a spinner; reports errors as toasts. */
export async function busy(button, action) {
  const original = [...button.childNodes];
  button.disabled = true;
  button.replaceChildren(h('span', { class: 'spin', 'aria-hidden': 'true' }), ' Working…');
  try {
    return await action();
  } catch (err) {
    toast(err?.message || 'Something went wrong.', 'err');
    return undefined;
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.replaceChildren(...original);
    }
  }
}

/** Modal dialog. Resolves with the input value (or true) when confirmed, null when cancelled. */
export function dialog({ title, message, confirmLabel = 'Confirm', danger = false, input = null, body = null }) {
  return new Promise((resolve) => {
    const inputEl = input ? h('input', { class: 'input', type: input.type || 'text', placeholder: input.placeholder || '', autocomplete: input.autocomplete || 'off', required: true }) : null;
    const dlg = h('dialog', { class: 'dlg', 'aria-labelledby': 'dlgTitle' });
    const form = h('form', { method: 'dialog' },
      h('h2', { id: 'dlgTitle' }, title),
      message ? h('p', null, message) : null,
      body,
      inputEl ? field(input.label, inputEl) : null,
      h('div', { class: 'dlg-actions' },
        h('button', { class: 'btn ghost', type: 'button', onClick: () => dlg.close('cancel') }, 'Cancel'),
        h('button', { class: danger ? 'btn danger solid' : 'btn glow', type: 'submit', value: 'ok' }, confirmLabel)));
    form.addEventListener('submit', (e) => {
      if (inputEl && !inputEl.value.trim()) { e.preventDefault(); inputEl.focus(); return; }
      if (input?.mustEqual !== undefined && inputEl.value.trim() !== input.mustEqual) { e.preventDefault(); toast(`Type “${input.mustEqual}” to confirm.`, 'err'); }
    });
    dlg.append(form);
    dlg.addEventListener('close', () => {
      const confirmed = dlg.returnValue === 'ok';
      dlg.remove();
      resolve(confirmed ? (inputEl ? inputEl.value : true) : null);
    });
    document.body.append(dlg);
    dlg.showModal();
    (inputEl || form.querySelector('button[type="submit"]')).focus();
  });
}

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const UNITS = [['year', 31536e6], ['month', 2592e6], ['week', 6048e5], ['day', 864e5], ['hour', 36e5], ['minute', 6e4]];

export const fmt = {
  date: (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
  day: (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
  num: (n) => Number(n).toLocaleString(),
  ago(ms) {
    if (!ms) return 'never';
    const diff = ms - Date.now();
    for (const [unit, size] of UNITS) if (Math.abs(diff) >= size) return relative.format(Math.round(diff / size), unit);
    return 'just now';
  },
};

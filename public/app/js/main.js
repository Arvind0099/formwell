// Dashboard entry: hash router, auth state and the app shell.
import { api } from './api.js';
import { fmt, h, loading, meter, toast } from './dom.js';
import { accountView } from './views/account.js';
import { forgotView, loginView, resetView, signupView, verifyView } from './views/auth.js';
import { billingView } from './views/billing.js';
import { formView } from './views/form.js';
import { formsView } from './views/forms.js';
import { overviewView } from './views/overview.js';

const root = document.getElementById('app');
const state = { me: null };

const ROUTES = [
  { re: /^\/login$/, view: loginView, access: 'guest' },
  { re: /^\/signup$/, view: signupView, access: 'guest' },
  { re: /^\/forgot$/, view: forgotView, access: 'guest' },
  { re: /^\/reset$/, view: resetView, access: 'any' },
  { re: /^\/verify$/, view: verifyView, access: 'any' },
  { re: /^\/$/, view: overviewView, nav: 'overview' },
  { re: /^\/forms$/, view: formsView, nav: 'forms' },
  { re: /^\/forms\/([A-Za-z0-9]+)$/, view: formView, nav: 'forms', keys: ['formId'] },
  { re: /^\/billing$/, view: billingView, nav: 'billing' },
  { re: /^\/account$/, view: accountView, nav: 'account' },
];

const NAV = [
  { key: 'overview', path: '/', icon: '◧', label: 'Overview' },
  { key: 'forms', path: '/forms', icon: '✉', label: 'Forms' },
  { key: 'billing', path: '/billing', icon: '◎', label: 'Plan & billing' },
  { key: 'account', path: '/account', icon: '⚙', label: 'Account' },
];

export function navigate(path) {
  if (location.hash === `#${path}`) render();
  else location.hash = `#${path}`;
}

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, qs = ''] = raw.split('?');
  return { path: path || '/', query: new URLSearchParams(qs) };
}

async function loadMe() {
  try {
    state.me = await api('/auth/me');
  } catch (err) {
    if (err.status !== 401) throw err;
    state.me = null;
  }
}

async function logout() {
  try { await api('/auth/logout', { method: 'POST' }); } catch { /* signing out locally regardless */ }
  state.me = null;
  location.assign('/');
}

function toggleTheme() {
  const el = document.documentElement;
  const current = el.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  el.dataset.theme = current === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('theme', el.dataset.theme); } catch { /* storage blocked */ }
}

function usageCard(me) {
  const { used, limit } = me.usage;
  return h('div', { class: 'usage-card' },
    h('div', { class: 'top' }, h('b', null, `${me.plan.name} plan`), me.plan.id !== 'business' ? h('a', { href: '#/billing' }, 'Upgrade') : null),
    meter(used, limit),
    h('span', { class: 'muted' }, `${fmt.num(used)} of ${fmt.num(limit)} submissions this month`));
}

function shell(content, active) {
  const me = state.me;
  return h('div', { class: 'shell' },
    h('aside', { class: 'side' },
      h('a', { class: 'brand', href: '#/', 'aria-label': 'Formwell dashboard home' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), h('span', null, 'Form', h('b', null, 'well'))),
      h('nav', { class: 'side-nav', 'aria-label': 'Dashboard' },
        NAV.map((item) => h('a', { href: `#${item.path}`, class: item.key === active ? 'on' : null, 'aria-current': item.key === active ? 'page' : null },
          h('span', { class: 'ni', 'aria-hidden': 'true' }, item.icon), item.label)),
        h('a', { href: '/docs', target: '_blank', rel: 'noopener' }, h('span', { class: 'ni', 'aria-hidden': 'true' }, '⌘'), 'Docs ↗')),
      usageCard(me),
      h('div', { class: 'side-user' },
        h('div', { class: 'who' }, h('b', null, me.user.name || me.user.email.split('@')[0]), h('small', null, me.user.email)),
        h('div', { class: 'toolbar' },
          h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Toggle theme', onClick: toggleTheme }, '◐'),
          h('button', { class: 'btn ghost sm', type: 'button', onClick: logout }, 'Sign out')))),
    h('main', { class: 'main', id: 'main', tabindex: '-1' }, content));
}

function errorPanel(err) {
  return h('div', { class: 'page' }, h('div', { class: 'panel empty' },
    h('div', { class: 'big', 'aria-hidden': 'true' }, '⚠'), h('h2', null, err.status === 404 ? 'Not found' : 'Something went wrong'),
    h('p', null, err.message || 'Please try again.'), h('a', { class: 'btn ghost', href: '#/' }, 'Back to overview')));
}

let renderId = 0;

async function render() {
  const id = ++renderId;
  const { path, query } = parseHash();
  const route = ROUTES.find((r) => r.re.test(path));
  if (!route) return navigate('/');
  if (route.access === 'guest' && state.me) return navigate('/');
  if (!route.access && !state.me) return navigate('/login');

  const match = path.match(route.re);
  const params = Object.fromEntries((route.keys ?? []).map((k, i) => [k, match[i + 1]]));
  const ctx = {
    params, query, state, navigate,
    reload: () => render(),
    setMe: (me) => { state.me = me; },
    refreshMe: async () => { await loadMe(); },
  };
  if (!route.access && root.querySelector('.shell')) root.querySelector('#main').replaceChildren(loading());
  try {
    // Keep the sidebar's plan and usage current: submissions arrive while the dashboard is open.
    if (!route.access) await loadMe();
    if (!route.access && !state.me) return navigate('/login');
    const node = await route.view(ctx);
    if (id !== renderId) return;
    root.replaceChildren(route.access ? node : shell(node, route.nav));
    document.title = `${node.dataset?.title ?? 'Dashboard'} — Formwell`;
    (root.querySelector('[data-focus]') ?? root.querySelector('h1'))?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  } catch (err) {
    if (id !== renderId) return;
    if (err.status === 401) { state.me = null; return navigate('/login'); }
    root.replaceChildren(state.me ? shell(errorPanel(err), route.nav) : errorPanel(err));
  }
  return undefined;
}

window.addEventListener('fw:unauthorized', () => {
  if (!state.me) return;
  state.me = null;
  toast('Your session ended. Please sign in again.', 'err');
  navigate('/login');
});
window.addEventListener('hashchange', render);

loadMe()
  .then(render)
  .catch(() => root.replaceChildren(errorPanel({ message: 'Could not reach the server. Check your connection and refresh.' })));

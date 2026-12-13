// Sign in, sign up, password reset and email verification screens.
import { api } from '../api.js';
import { field, h, toast } from '../dom.js';

function authCard(title, subtitle, ...content) {
  const card = h('div', { class: 'auth' }, h('div', { class: 'card glow-border' },
    h('a', { class: 'brand', href: '/' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), h('span', null, 'Form', h('b', null, 'well'))),
    h('h1', { tabindex: '-1', 'data-focus': '' }, title), subtitle ? h('p', { class: 'muted' }, subtitle) : null, ...content));
  card.dataset.title = title;
  return card;
}

/** Builds a form whose submit runs `onSubmit(values)`; errors show inline. */
function authForm(fields, submitLabel, onSubmit) {
  const msg = h('p', { class: 'form-msg', role: 'status', 'aria-live': 'polite' });
  const button = h('button', { class: 'btn glow', type: 'submit', style: 'width:100%' }, submitLabel);
  const form = h('form', { novalidate: true }, fields, msg, button);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    const values = Object.fromEntries(new FormData(form).entries());
    button.disabled = true;
    msg.className = 'form-msg';
    msg.textContent = 'Working…';
    try {
      await onSubmit(values, msg);
    } catch (err) {
      msg.className = 'form-msg err';
      msg.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  });
  return form;
}

const emailInput = () => h('input', { name: 'email', type: 'email', autocomplete: 'email', required: true, placeholder: 'you@company.com' });

export async function loginView(ctx) {
  return authCard('Welcome back', 'Sign in to see your forms and submissions.',
    authForm([
      field('Email', emailInput()),
      field('Password', h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
    ], 'Sign in', async (values) => {
      ctx.setMe(await api('/auth/login', { method: 'POST', body: values }));
      ctx.navigate('/');
    }),
    h('p', { class: 'alt' }, h('a', { href: '#/forgot' }, 'Forgot your password?')),
    h('p', { class: 'alt' }, 'New here? ', h('a', { href: '#/signup' }, 'Create a free account')));
}

export async function signupView(ctx) {
  return authCard('Create your account', 'Free forever for small sites. No card needed.',
    authForm([
      field('Name', h('input', { name: 'name', autocomplete: 'name', maxlength: '80', placeholder: 'Aarav Sharma' })),
      field('Email', emailInput()),
      field('Password', h('input', { name: 'password', type: 'password', autocomplete: 'new-password', required: true, minlength: '10' }), 'At least 10 characters.'),
    ], 'Create account', async (values) => {
      ctx.setMe(await api('/auth/signup', { method: 'POST', body: values }));
      toast('Welcome to Formwell! Create your first form to get an endpoint.');
      ctx.navigate('/forms');
    }),
    h('p', { class: 'small muted' }, 'By signing up you agree to the ', h('a', { href: '/terms' }, 'Terms'), ' and ', h('a', { href: '/privacy' }, 'Privacy Policy'), '.'),
    h('p', { class: 'alt' }, 'Already have an account? ', h('a', { href: '#/login' }, 'Sign in')));
}

export async function forgotView() {
  return authCard('Reset your password', 'We will email you a link to choose a new password.',
    authForm([field('Email', emailInput())], 'Send reset link', async (values, msg) => {
      await api('/auth/forgot-password', { method: 'POST', body: values });
      msg.className = 'form-msg ok';
      msg.textContent = 'If an account exists for that address, a reset link is on its way. It expires in 1 hour.';
    }),
    h('p', { class: 'alt' }, h('a', { href: '#/login' }, '← Back to sign in')));
}

export async function resetView(ctx) {
  const token = ctx.query.get('token') ?? '';
  if (!token) return authCard('Link incomplete', 'Open the reset link from your email again, or request a new one.', h('a', { class: 'btn ghost', href: '#/forgot' }, 'Request a new link'));
  return authCard('Choose a new password', 'You will be signed out of other devices.',
    authForm([
      field('New password', h('input', { name: 'password', type: 'password', autocomplete: 'new-password', required: true, minlength: '10' }), 'At least 10 characters.'),
    ], 'Save password', async (values) => {
      await api('/auth/reset-password', { method: 'POST', body: { token, password: values.password } });
      ctx.setMe(null);
      toast('Password updated. Please sign in.');
      ctx.navigate('/login');
    }));
}

export async function verifyView(ctx) {
  const token = ctx.query.get('token') ?? '';
  try {
    await api('/auth/verify-email', { method: 'POST', body: { token } });
    if (ctx.state.me) await ctx.refreshMe();
    return authCard('Email confirmed ✓', 'You will now get an email for every new submission.',
      h('a', { class: 'btn glow', href: ctx.state.me ? '#/' : '#/login', style: 'width:100%' }, ctx.state.me ? 'Go to dashboard' : 'Sign in'));
  } catch (err) {
    return authCard('Link not valid', err.message, h('a', { class: 'btn ghost', href: ctx.state.me ? '#/account' : '#/login' }, ctx.state.me ? 'Send a new link' : 'Sign in'));
  }
}

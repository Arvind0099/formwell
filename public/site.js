// Marketing-site behaviour. Progressive enhancement only: every page works without it.
(() => {
  const root = document.documentElement;

  // Theme toggle (boot.js applies the saved choice before first paint).
  document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const current = root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      const next = current === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next;
      try { localStorage.setItem('theme', next); } catch { /* storage blocked */ }
    });
  });

  // Hairline under the sticky header once the page scrolls.
  const head = document.querySelector('.site-head');
  if (head) {
    const sync = () => head.classList.toggle('scrolled', window.scrollY > 4);
    sync();
    window.addEventListener('scroll', sync, { passive: true });
  }

  // Close the mobile menu after choosing a link.
  document.querySelectorAll('.nav-menu a').forEach((a) => a.addEventListener('click', () => a.closest('details')?.removeAttribute('open')));

  // Example URLs show the address the visitor is actually on.
  document.querySelectorAll('.origin').forEach((el) => { el.textContent = location.origin; });

  // Thank-you page: link back to the page that sent the form, if it was a normal web page.
  const back = document.getElementById('backLink');
  if (back) {
    let target = null;
    try {
      const ref = document.referrer ? new URL(document.referrer) : null;
      if (ref && (ref.protocol === 'https:' || ref.protocol === 'http:') && ref.origin !== location.origin) target = ref.href;
    } catch { /* malformed referrer */ }
    if (target) back.href = target;
    else back.hidden = true;
  }

  // Signed-in visitors see "Dashboard" instead of sign-up prompts.
  if (document.querySelector('[data-session-link], [data-session-cta]')) {
    fetch('/api/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!body?.ok) return;
        document.querySelectorAll('[data-session-link]').forEach((a) => { a.href = '/app/'; a.textContent = 'Dashboard'; });
        document.querySelectorAll('[data-session-cta]').forEach((a) => { a.href = '/app/'; a.textContent = 'Open dashboard'; });
      })
      .catch(() => { /* offline or API unavailable: keep the default links */ });
  }
})();

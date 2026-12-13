// Runs synchronously in <head>: marks JS as available (so animated states start hidden without a flash)
// and applies the saved theme before first paint. Kept external so the CSP needs no 'unsafe-inline' for scripts.
document.documentElement.classList.add('has-js');
try {
  var savedTheme = localStorage.getItem('theme');
  if (savedTheme === 'light' || savedTheme === 'dark') document.documentElement.dataset.theme = savedTheme;
} catch (e) { /* storage blocked: fall back to system theme */ }

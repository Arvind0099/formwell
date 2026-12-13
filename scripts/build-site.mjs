#!/usr/bin/env node
// Builds the public marketing pages from site/pages/**.html into public/, wrapping each in the shared
// head (SEO, Open Graph, JSON-LD), header and footer, and writes sitemap.xml and robots.txt.
//
//   node scripts/build-site.mjs                      uses siteUrl from site/site.config.json
//   SITE_URL=https://formwell.dev node scripts/build-site.mjs
//
// Each page starts with a <!--meta {json} --> block: title, description, path (clean URL), and optionally
// nav, noindex, bare (no header/footer), jsonLd (array), ogTitle, updated (YYYY-MM-DD), priority.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAGES_DIR = join(ROOT, 'site', 'pages');
const OUT_DIR = join(ROOT, 'public');
const config = JSON.parse(await readFile(join(ROOT, 'site', 'site.config.json'), 'utf8'));
const SITE_URL = new URL(process.env.SITE_URL || config.siteUrl).origin; // throws on a malformed URL
const TODAY = new Date().toISOString().slice(0, 10);

const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const abs = (path) => `${SITE_URL}${path}`;

async function listPages(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listPages(full)));
    else if (entry.name.endsWith('.html')) out.push(full);
  }
  return out;
}

function parsePage(source, file) {
  const match = source.match(/^<!--meta\s*([\s\S]*?)-->\s*/);
  if (!match) throw new Error(`${file}: missing <!--meta {…} --> header`);
  const meta = JSON.parse(match[1]);
  for (const key of ['title', 'description', 'path']) if (!meta[key]) throw new Error(`${file}: meta.${key} is required`);
  if (!/^\/[^\s"'<>]*$/.test(meta.path)) throw new Error(`${file}: meta.path must start with / and contain no spaces or quotes`);
  if (meta.priority !== undefined && typeof meta.priority !== 'number') throw new Error(`${file}: meta.priority must be a number`);
  return { meta, body: source.slice(match[0].length) };
}

const NAV = [
  { key: 'features', href: '/#features', label: 'Features' },
  { key: 'pricing', href: '/pricing', label: 'Pricing' },
  { key: 'docs', href: '/docs', label: 'Docs' },
  { key: 'guides', href: '/guides/', label: 'Guides' },
];

const GUIDES = [
  ['/guides/static-html-contact-form', 'Static HTML & GitHub Pages'],
  ['/guides/nextjs-contact-form', 'Next.js'],
  ['/guides/astro-contact-form', 'Astro'],
  ['/guides/hugo-contact-form', 'Hugo'],
  ['/guides/jekyll-contact-form', 'Jekyll'],
];

const organization = {
  '@type': 'Organization', '@id': `${SITE_URL}/#org`, name: config.name, url: `${SITE_URL}/`, logo: abs('/icon-512.png'),
  ...(config.supportEmail ? { email: config.supportEmail } : {}),
};

function head(meta) {
  const url = abs(meta.path);
  const title = meta.path === '/' ? meta.title : `${meta.title} — ${config.name}`;
  const ldGraph = [organization, { '@type': 'WebSite', '@id': `${SITE_URL}/#site`, name: config.name, url: `${SITE_URL}/`, publisher: { '@id': `${SITE_URL}/#org` } }, ...(meta.jsonLd ?? [])];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(meta.description)}">
${meta.noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${esc(url)}">`}
<meta name="theme-color" content="${esc(config.themeColor)}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta property="og:type" content="${esc(meta.ogType ?? 'website')}">
<meta property="og:site_name" content="${esc(config.name)}">
<meta property="og:title" content="${esc(meta.ogTitle ?? title)}">
<meta property="og:description" content="${esc(meta.description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(abs('/og.png'))}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(`${config.name}: ${config.tagline}`)}">
<meta name="twitter:card" content="summary_large_image">
${config.twitter ? `<meta name="twitter:site" content="${esc(config.twitter)}">\n` : ''}<script src="/boot.js"></script>
<link rel="stylesheet" href="/styles.css">
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': ldGraph }).replace(/</g, '\\u003c')}</script>
</head>`;
}

function header(meta) {
  const links = NAV.map((n) => `<a href="${n.href}"${n.key === meta.nav ? ' aria-current="page"' : ''}>${n.label}</a>`).join('');
  return `<a class="skip" href="#main">Skip to content</a>
<header class="site-head">
  <div class="wrap">
    <a class="brand" href="/" aria-label="${esc(config.name)} home"><span class="brand-mark" aria-hidden="true"></span><span>Form<b>well</b></span></a>
    <nav class="site-nav" aria-label="Main">${links}</nav>
    <div class="head-tools">
      <button class="iconbtn hide-sm" type="button" data-theme-toggle aria-label="Switch light or dark theme">◐</button>
      <a class="btn ghost sm hide-sm" href="/app/#/login" data-session-link>Sign in</a>
      <a class="btn glow sm" href="/app/#/signup" data-session-cta>Start free</a>
      <details class="nav-menu">
        <summary class="iconbtn" aria-label="Menu">☰</summary>
        <div class="panel-menu">${links}<a href="/app/#/login" data-session-link>Sign in</a><button class="btn ghost sm" type="button" data-theme-toggle>Switch theme</button></div>
      </details>
    </div>
  </div>
</header>`;
}

function footer() {
  const guideLinks = GUIDES.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join('');
  const contact = config.supportEmail ? `<li><a href="mailto:${esc(config.supportEmail)}">Contact</a></li>` : '';
  return `<footer class="site-foot">
  <div class="wrap">
    <div class="foot-grid">
      <div><a class="brand" href="/"><span class="brand-mark" aria-hidden="true"></span><span>Form<b>well</b></span></a>
        <p class="muted" style="margin-top:12px;max-width:30ch">${esc(config.tagline)}. Runs on Cloudflare’s global network.</p></div>
      <div><h4>Product</h4><ul><li><a href="/#features">Features</a></li><li><a href="/pricing">Pricing</a></li><li><a href="/docs">Docs</a></li><li><a href="/app/">Dashboard</a></li></ul></div>
      <div><h4>Guides</h4><ul>${guideLinks}</ul></div>
      <div><h4>Company</h4><ul><li><a href="/terms">Terms</a></li><li><a href="/privacy">Privacy</a></li>${contact}</ul></div>
    </div>
    <div class="foot-bottom"><span>© ${new Date().getFullYear()} ${esc(config.name)}</span><span>No tracking cookies. Visitor IPs are hashed, never stored.</span></div>
  </div>
</footer>`;
}

function render(meta, body) {
  const content = body.replaceAll('{{SITE_URL}}', SITE_URL).replaceAll('{{SITE_HOST}}', new URL(SITE_URL).host);
  const main = `<main id="main">\n${content.trim()}\n</main>`;
  const bodyHtml = meta.bare ? main : `${header(meta)}\n${main}\n${footer()}`;
  return `${head(meta)}\n<body>\n${bodyHtml}\n<script src="/site.js" defer></script>\n</body>\n</html>\n`;
}

const sitemapEntries = [];
for (const file of await listPages(PAGES_DIR)) {
  const { meta, body } = parsePage(await readFile(file, 'utf8'), file);
  const outFile = join(OUT_DIR, relative(PAGES_DIR, file));
  await mkdir(dirname(outFile), { recursive: true });
  await writeFile(outFile, render(meta, body));
  if (!meta.noindex) sitemapEntries.push({ loc: abs(meta.path), lastmod: meta.updated ?? TODAY, priority: meta.priority ?? 0.6 });
  console.log(`built ${relative(ROOT, outFile)}  →  ${meta.path}`);
}

sitemapEntries.sort((a, b) => b.priority - a.priority || a.loc.localeCompare(b.loc));
await writeFile(join(OUT_DIR, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapEntries.map((e) => `  <url><loc>${esc(e.loc)}</loc><lastmod>${e.lastmod}</lastmod><priority>${e.priority.toFixed(1)}</priority></url>`).join('\n')}
</urlset>
`);
await writeFile(join(OUT_DIR, 'robots.txt'), `User-agent: *
Allow: /
Disallow: /app/
Disallow: /api/
Disallow: /f/
Disallow: /thanks

Sitemap: ${abs('/sitemap.xml')}
`);
await writeFile(join(OUT_DIR, 'site.webmanifest'), `${JSON.stringify({
  name: config.name, short_name: config.name, description: config.description, start_url: '/app/', scope: '/', display: 'standalone',
  background_color: config.themeColor, theme_color: config.themeColor,
  icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }, { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }],
}, null, 2)}\n`);
console.log(`sitemap.xml (${sitemapEntries.length} urls), robots.txt, site.webmanifest — site URL ${SITE_URL}`);

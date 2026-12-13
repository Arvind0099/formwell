#!/usr/bin/env node
// Renders the social share image and PNG app icons from site/assets/*.html using a locally installed
// Chromium browser (Edge or Chrome) in headless mode. Run after changing the brand:  npm run build:images
// Set BROWSER=/path/to/chrome to use a specific binary.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CANDIDATES = [
  process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const browser = CANDIDATES.find((p) => existsSync(p));
if (!browser) throw new Error('No Chromium browser found. Set BROWSER=/path/to/chrome.');

const RENDER_TIMEOUT_MS = 30_000;

function shot(source, out, width, height, query = '') {
  const url = `${pathToFileURL(join(ROOT, 'site', 'assets', source)).href}${query}`;
  const target = join(ROOT, 'public', out);
  const before = existsSync(target) ? statSync(target).mtimeMs : 0;
  // A throwaway profile stops headless mode handing off to an already-open browser window.
  const profile = mkdtempSync(join(tmpdir(), 'formwell-render-'));
  try {
    execFileSync(browser, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', `--user-data-dir=${profile}`,
      '--default-background-color=00000000', `--window-size=${width},${height}`, `--screenshot=${target}`, url,
    ], { stdio: 'ignore', timeout: RENDER_TIMEOUT_MS });
  } finally {
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (err) {
      console.warn(`warning: could not remove temp profile ${profile} (${err.code}); it is safe to delete later`);
    }
  }
  if (!existsSync(target) || statSync(target).mtimeMs <= before) throw new Error(`Browser did not write public/${out}`);
  console.log(`rendered public/${out} (${width}×${height})`);
}

shot('og.html', 'og.png', 1200, 630);
for (const [name, size] of [['favicon-32.png', 32], ['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512]]) {
  shot('icon.html', name, size, size, `?size=${size}`);
}

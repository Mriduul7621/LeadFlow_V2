#!/usr/bin/env node
/**
 * Hub-entry direct sign-in screenshot check (Mahadi 2026-12-06):
 * arriving from Agent Hub shows a "Signing you in…" screen (never
 * the credential form) while the token exchanges; on failure the
 * normal form returns with the reason inline.
 *
 * Fixture only: renders the REAL compiled app CSS
 * (dist/assets/*.css) with the exact signing-in + login markup
 * from src/modules/auth/pages/Login.tsx. Images are inlined as
 * data URIs from public/ so no server is needed. No real users.
 *
 * Usage: npm run build:web && node scripts/shot-hub-entry-direct.mjs
 * Output: qa/hub-entry-direct/signing-in-{390,360}.png
 *         qa/hub-entry-direct/form-with-error-{390,360}.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from '/home/hatch/workspace/agent-hub-one-app/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QA_DIR = path.join(ROOT, 'qa', 'hub-entry-direct');
const CHROME = '/opt/meta-chromium/chrome';

const cssFile = fs.readdirSync(path.join(ROOT, 'dist', 'assets')).find((f) => f.endsWith('.css'));
let css = fs.readFileSync(path.join(ROOT, 'dist', 'assets', cssFile), 'utf8');

const dataUri = (file, mime) =>
  `data:${mime};base64,${fs.readFileSync(path.join(ROOT, 'public', file)).toString('base64')}`;
const iconUri = dataUri('icon.svg', 'image/svg+xml');
const logoUri = dataUri('shanta-life-logo.png', 'image/png');
if (css.includes('login-background.png')) {
  css = css.replaceAll('/login-background.png', dataUri('login-background.png', 'image/png'));
}

const signingInHtml = `<!doctype html><html><head><meta charset="utf-8"><style>${css}
body{margin:0}
</style></head><body>
<div id="login-page-container" class="leadflow-auth-root">
  <section class="leadflow-splash-screen" aria-label="Signing you in from Agent Hub">
    <div class="leadflow-splash-brand">
      <img src="${iconUri}" alt="" class="leadflow-splash-icon" />
      <div class="leadflow-wordmark" aria-label="LeadFlow">LeadFlow</div>
      <p class="leadflow-tagline">Signing you in…</p>
      <span class="leadflow-spinner" aria-hidden="true"></span>
    </div>
    <div class="leadflow-splash-footer">
      <img src="${logoUri}" alt="Shanta Life" class="leadflow-splash-footer-logo" />
      <span>Developed by Training &amp; Development Department</span>
    </div>
  </section>
</div>
</body></html>`;

const formHtml = `<!doctype html><html><head><meta charset="utf-8"><style>${css}
body{margin:0}
</style></head><body>
<div id="login-page-container" class="leadflow-auth-root">
  <section class="leadflow-login-screen">
    <div class="leadflow-login-content">
      <div class="leadflow-login-brand">
        <img src="${iconUri}" alt="" class="leadflow-login-brand-icon" />
        <span>LeadFlow</span>
      </div>
      <div class="leadflow-login-heading">
        <h1>Welcome Back</h1>
        <p>Sign in to your Lead Management System</p>
      </div>
      <div class="leadflow-login-form">
        <p class="leadflow-field-error" role="alert">Hub sign-in failed. Please sign in with your LeadFlow credentials.</p>
        <form class="leadflow-credentials-form" id="credential-form">
          <div class="leadflow-login-field"><label for="employee-id">Employee ID, FA Code or Email</label><input id="employee-id" type="text" placeholder="Enter your employee ID, FA code or email" /></div>
          <div class="leadflow-login-field"><label for="employee-password">Password</label><input id="employee-password" type="password" placeholder="Enter your password" /></div>
          <button type="submit" class="leadflow-login-submit" id="form-submit-btn">Sign In</button>
        </form>
        <p class="leadflow-login-help">First time here? Your admin creates your account.</p>
      </div>
    </div>
    <footer class="leadflow-auth-footer">
      <img src="${logoUri}" alt="Shanta Life" class="leadflow-auth-footer-logo" />
      <span>LeadFlow • Shanta Life Insurance PLC</span>
    </footer>
  </section>
</div>
</body></html>`;

fs.mkdirSync(QA_DIR, { recursive: true });
fs.writeFileSync('/tmp/webgl-policy.txt', 'hatch-webgl-all-origins-v1\n');
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--no-sandbox',
    '--disable-gpu',
    '--hatch-webgl-allowed-domains-file=/tmp/webgl-policy.txt',
    '--hatch-webgl-allowed-domains-sha256=8097045f0459c96c4cdc76e3a1af4e0f43f640b4b59c43d6db35e3641c0264c6',
  ],
});
const shots = [
  ['signing-in', signingInHtml],
  ['form-with-error', formHtml],
];
for (const [name, html] of shots) {
  for (const width of [390, 360]) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 844 });
    await page.setContent(html, { waitUntil: 'load' });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    const file = path.join(QA_DIR, `${name}-${width}.png`);
    await page.screenshot({ path: file });
    console.log(`${file} overflow=${overflow}`);
    await page.close();
  }
}
await browser.close();

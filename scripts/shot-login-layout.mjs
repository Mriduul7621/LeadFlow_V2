#!/usr/bin/env node
/**
 * Login-layout screenshot check (Mahadi 2026-12-06): PR #204's
 * chips commit was built on a stale index.css base and clobbered
 * the Redesign Batch 1 splash/login CSS — the footer logo
 * (2834x1920 natural size) rendered giant, the old
 * login-background.png cover came back, and the login content
 * was squeezed to the top.
 *
 * Fixture only: renders the REAL compiled app CSS
 * (dist/assets/*.css) with the exact login + splash markup from
 * src/modules/auth/pages/Login.tsx. Images are inlined as data
 * URIs from public/ so no server is needed. No real users.
 *
 * Usage: npm run build:web && node scripts/shot-login-layout.mjs <label>
 * Output: qa/login-layout/<label>-login-{1920,1280,390,360}.png
 *         qa/login-layout/<label>-splash-390.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from '/home/hatch/workspace/agent-hub-one-app/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QA_DIR = path.join(ROOT, 'qa', 'login-layout');
const CHROME = '/opt/meta-chromium/chrome';
const label = process.argv[2] || 'after';

const cssFile = fs.readdirSync(path.join(ROOT, 'dist', 'assets')).find((f) => f.endsWith('.css'));
let css = fs.readFileSync(path.join(ROOT, 'dist', 'assets', cssFile), 'utf8');

const dataUri = (file, mime) =>
  `data:${mime};base64,${fs.readFileSync(path.join(ROOT, 'public', file)).toString('base64')}`;
const iconUri = dataUri('icon.svg', 'image/svg+xml');
const logoUri = dataUri('shanta-life-logo.png', 'image/png');
// Pre-fix CSS references the photo background by URL; inline it so
// the "before" capture reproduces the live broken state faithfully.
if (css.includes('login-background.png')) {
  css = css.replaceAll('/login-background.png', dataUri('login-background.png', 'image/png'));
}

const loginHtml = `<!doctype html><html><head><meta charset="utf-8"><style>${css}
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

const splashHtml = `<!doctype html><html><head><meta charset="utf-8"><style>${css}
body{margin:0}
</style></head><body>
<div id="login-page-container" class="leadflow-auth-root">
  <section class="leadflow-splash-screen" aria-label="LeadFlow splash screen">
    <div class="leadflow-splash-brand">
      <img src="${iconUri}" alt="" class="leadflow-splash-icon" />
      <div class="leadflow-wordmark" aria-label="LeadFlow">LeadFlow</div>
      <p class="leadflow-tagline">CAPTURE • FOLLOW UP • CONVERT</p>
      <span class="leadflow-splash-rule" aria-hidden="true"></span>
    </div>
    <div class="leadflow-splash-footer">
      <img src="${logoUri}" alt="Shanta Life" class="leadflow-splash-footer-logo" />
      <span>Developed by Training &amp; Development Department</span>
    </div>
  </section>
</div>
</body></html>`;

fs.mkdirSync(QA_DIR, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--no-sandbox', '--disable-dev-shm-usage',
    '--hatch-webgl-allowed-domains-file=/tmp/webgl-policy.txt',
    '--hatch-webgl-allowed-domains-sha256=8097045f0459c96c4cdc76e3a1af4e0f43f640b4b59c43d6db35e3641c0264c6',
  ],
});

const viewports = [
  { name: '1920', width: 1920, height: 1080, dsf: 1 },
  { name: '1280', width: 1280, height: 800, dsf: 1 },
  { name: '390', width: 390, height: 844, dsf: 2 },
  { name: '360', width: 360, height: 740, dsf: 2 },
];

for (const vp of viewports) {
  const page = await browser.newPage();
  await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: vp.dsf });
  await page.setContent(loginHtml, { waitUntil: 'load' });
  const m = await page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      content: rect('.leadflow-login-content'),
      brandIcon: rect('.leadflow-login-brand-icon'),
      footerLogo: rect('.leadflow-auth-footer-logo'),
      submit: rect('.leadflow-login-submit'),
    };
  });
  console.log(label, 'login', vp.name, JSON.stringify(m));
  await page.screenshot({ path: path.join(QA_DIR, `${label}-login-${vp.name}.png`) });
  await page.close();
}

{
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.setContent(splashHtml, { waitUntil: 'load' });
  const m = await page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      splashIcon: rect('.leadflow-splash-icon'),
      splashFooterLogo: rect('.leadflow-splash-footer-logo'),
    };
  });
  console.log(label, 'splash 390', JSON.stringify(m));
  await page.screenshot({ path: path.join(QA_DIR, `${label}-splash-390.png`) });
  await page.close();
}

await browser.close();
console.log('DONE');

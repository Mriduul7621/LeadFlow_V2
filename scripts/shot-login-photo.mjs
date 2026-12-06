#!/usr/bin/env node
/**
 * Login photo-background + LH-style card screenshot check
 * (Mahadi 2026-12-06): photo background restored on splash +
 * login, login form restyled like the Learning Hub login (white
 * rounded card, labels above inputs, olive submit).
 *
 * Fixture only: renders the REAL compiled app CSS
 * (dist/assets/*.css) with the exact login + splash markup from
 * src/modules/auth/pages/Login.tsx. Images are inlined as data
 * URIs from public/ so no server is needed. No real users.
 *
 * Usage: npm run build:web && node scripts/shot-login-photo.mjs
 * Output: qa/login-photo/login-{1920,1280,390,360}.png
 *         qa/login-photo/splash-{1920,390}.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from '/home/hatch/workspace/agent-hub-one-app/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QA_DIR = path.join(ROOT, 'qa', 'login-photo');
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
    const label = document.querySelector('.leadflow-login-field > label');
    const input = document.querySelector('.leadflow-login-field input');
    const card = document.querySelector('.leadflow-login-content');
    const cs = getComputedStyle(card);
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      card: rect('.leadflow-login-content'),
      cardBg: cs.backgroundColor,
      cardRadius: cs.borderRadius,
      brandIcon: rect('.leadflow-login-brand-icon'),
      input: rect('.leadflow-login-field input'),
      labelAboveInput: label && input
        ? Math.round(label.getBoundingClientRect().bottom) <= Math.round(input.getBoundingClientRect().top)
        : null,
      submit: rect('.leadflow-login-submit'),
      footerLogo: rect('.leadflow-auth-footer-logo'),
      screenBgImage: getComputedStyle(document.querySelector('.leadflow-login-screen')).backgroundImage.slice(0, 40),
    };
  });
  console.log('login', vp.name, JSON.stringify(m));
  await page.screenshot({ path: path.join(QA_DIR, `login-${vp.name}.png`) });
  await page.close();
}

for (const vp of [{ name: '1920', width: 1920, height: 1080, dsf: 1 }, { name: '390', width: 390, height: 844, dsf: 2 }]) {
  const page = await browser.newPage();
  await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: vp.dsf });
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
      screenBgImage: getComputedStyle(document.querySelector('.leadflow-splash-screen')).backgroundImage.slice(0, 40),
    };
  });
  console.log('splash', vp.name, JSON.stringify(m));
  await page.screenshot({ path: path.join(QA_DIR, `splash-${vp.name}.png`) });
  await page.close();
}

await browser.close();
console.log('DONE');

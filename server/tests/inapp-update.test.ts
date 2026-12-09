/**
 * inapp-update.test.ts — standalone in-app update bottom bar
 * (Mahadi, 2026-12-09; ported from Agent Hub 63a2ad7). Pins the
 * Messenger-style state machine (Update available → downloading %
 * → Download complete + Install), the https URL resolution for
 * the native downloader, and the wiring: embedded Hub mode stays
 * fully suppressed, the mobile-web download card is unchanged,
 * and the native plugin/permission/registration ship in the repo.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  displayPercent,
  formatMb,
  resolveUpdateUrl,
  updateBarView,
} from '../../src/design/inAppUpdateLogic';

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('update progress helpers', () => {
  it('displayPercent clamps and hides unknown total', () => {
    assert.equal(displayPercent(null), null);
    assert.equal(displayPercent({ downloaded: 1, total: 0, percent: -1 }), null);
    assert.equal(displayPercent({ downloaded: 5, total: 10, percent: 50.4 }), 50);
    assert.equal(displayPercent({ downloaded: 5, total: 10, percent: 140 }), 100);
    assert.equal(displayPercent({ downloaded: 0, total: 10, percent: -5 }), null);
  });

  it('formatMb renders one decimal', () => {
    assert.equal(formatMb(0), '0 MB');
    assert.equal(formatMb(6929192), '6.6 MB');
    assert.equal(formatMb(1024 * 1024), '1.0 MB');
  });
});

describe('native download URL resolution', () => {
  it('resolves the same-origin APK route against the https shell origin', () => {
    assert.equal(
      resolveUpdateUrl('/api/download-apk', 'https://lead-flow-jet.vercel.app'),
      'https://lead-flow-jet.vercel.app/api/download-apk',
    );
  });

  it('passes an absolute https URL through unchanged', () => {
    assert.equal(
      resolveUpdateUrl('https://example.com/app.apk', 'https://lead-flow-jet.vercel.app'),
      'https://example.com/app.apk',
    );
  });

  it('rejects anything that does not end up https (plain-link fallback)', () => {
    assert.equal(resolveUpdateUrl('/api/download-apk', 'http://localhost:5173'), null);
    assert.equal(resolveUpdateUrl('http://example.com/app.apk', 'https://x.app'), null);
    assert.equal(resolveUpdateUrl('javascript:alert(1)', 'https://x.app'), null);
  });
});

describe('bottom-bar state machine', () => {
  it('idle: Update available + Update button, no progress', () => {
    const v = updateBarView('idle', null);
    assert.equal(v.title, 'available');
    assert.equal(v.action, 'update');
    assert.equal(v.showProgress, false);
    assert.equal(v.downloaded, false);
  });

  it('downloading: percent title + progress fill, no button', () => {
    const v = updateBarView('downloading', { downloaded: 42, total: 100, percent: 42 });
    assert.equal(v.title, 'downloading');
    assert.equal(v.percent, 42);
    assert.equal(v.showProgress, true);
    assert.equal(v.action, null);
  });

  it('downloading with unknown total: indeterminate fill, still no button', () => {
    const v = updateBarView('downloading', { downloaded: 42, total: 0, percent: -1 });
    assert.equal(v.percent, null);
    assert.equal(v.showProgress, true);
    assert.equal(v.action, null);
  });

  it('ready: Download complete + Install button', () => {
    const v = updateBarView('ready', null);
    assert.equal(v.title, 'complete');
    assert.equal(v.action, 'install');
    assert.equal(v.downloaded, true);
    assert.equal(v.showProgress, false);
  });

  it('needs-permission: allow-install note, Install stays tappable', () => {
    const v = updateBarView('needs-permission', null);
    assert.equal(v.note, 'allow-install');
    assert.equal(v.action, 'install');
    assert.equal(v.downloaded, true);
  });

  it('installing: complete title, Install stays for the return trip', () => {
    const v = updateBarView('installing', null);
    assert.equal(v.title, 'complete');
    assert.equal(v.action, 'install');
  });

  it('error: failed note + retry, never a dead end', () => {
    const v = updateBarView('error', null);
    assert.equal(v.note, 'failed');
    assert.equal(v.action, 'retry');
    assert.equal(v.downloaded, false);
  });
});

describe('in-app update wiring (source pins)', () => {
  const cards = read('../../src/design/AppPushCards.tsx');

  it('force update renders the bottom bar, not the old center card', () => {
    assert.match(cards, /ForceUpdateBar/);
    assert.match(cards, /lf-update-bar/);
    assert.match(cards, /updateBarView\(phase, progress\)/);
    assert.doesNotMatch(cards, /id="lf-update-title"/);
  });

  it('embedded Hub mode still suppresses everything (Hub owns updating)', () => {
    assert.match(cards, /if \(embeddedHub\) return null;/);
    assert.match(cards, /isHubEmbeddedSession\(\)/);
    // The bar is only reachable past the embedded early-return.
    assert.ok(
      cards.indexOf('if (embeddedHub) return null;') <
        cards.indexOf('<ForceUpdateBar'),
      'embedded check precedes the update bar',
    );
  });

  it('mobile-web download card is unchanged (Later = this visit only)', () => {
    assert.match(cards, /shouldShowDownloadCard\(/);
    assert.match(cards, /lf-push-later/);
    assert.match(cards, /setLaterClicked\(true\)/);
  });

  it('native flow needs the plugin AND an https URL; else plain link', () => {
    assert.match(cards, /inAppUpdateAvailable\(\) && downloadUrl !== null/);
    assert.match(cards, /href=\{config\.downloadUrl\}/);
    assert.match(cards, /downloadUpdate\(downloadUrl, setProgress\)/);
    assert.match(cards, /installUpdate\(\)/);
  });

  it('native plugin ships in the LeadFlow Android project', () => {
    const plugin = read(
      '../../android/app/src/main/java/com/shantalife/leadflow/AppUpdaterPlugin.java',
    );
    assert.match(plugin, /package com\.shantalife\.leadflow;/);
    assert.match(plugin, /@CapacitorPlugin\(name = "AppUpdater"\)/);
    assert.match(plugin, /leadflow-update\.apk/);
    assert.match(plugin, /downloadProgress/);
    assert.match(plugin, /ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
    assert.doesNotMatch(plugin, /agenthub|Agent Hub/);
  });

  it('plugin is registered and install permission declared', () => {
    const main = read(
      '../../android/app/src/main/java/com/shantalife/leadflow/MainActivity.java',
    );
    assert.match(main, /registerPlugin\(AppUpdaterPlugin\.class\)/);
    const manifest = read('../../android/app/src/main/AndroidManifest.xml');
    assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
    // FileProvider already declared; cache-path covers cache/updates/.
    assert.match(manifest, /\.fileprovider/);
    const paths = read('../../android/app/src/main/res/xml/file_paths.xml');
    assert.match(paths, /cache-path/);
  });

  it('version source is reused, not duplicated', () => {
    assert.match(cards, /fetch\('\/version\.json'/);
    assert.match(cards, /parseVersionConfig/);
    assert.match(cards, /shouldForceUpdate\(/);
  });
});

/**
 * app-push-cards.test.ts — download-push + force-update logic
 * (Mahadi, 2026-12-09; same pattern on Agent Hub / Learning Hub /
 * LeadFlow). Pins: mobile-web shows every visit (Later = this visit
 * only), installed app and desktop never see the download card,
 * force update only inside the app below minVersion, and a bad
 * remote config always fails open.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  compareVersions,
  parseVersion,
  parseVersionConfig,
  shouldForceUpdate,
  shouldShowDownloadCard,
  type DownloadCardVisibility,
} from '../../src/design/appCards';

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36';
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36';

const base: DownloadCardVisibility = {
  userAgent: ANDROID_UA,
  isNative: false,
  isStandalone: false,
  viewportWidth: 390,
  maxTouchPoints: 5,
  dismissedThisVisit: false,
};

describe('download push card visibility', () => {
  it('shows on Android and iPhone mobile web, every visit', () => {
    assert.equal(shouldShowDownloadCard(base), true);
    assert.equal(shouldShowDownloadCard({ ...base, userAgent: IPHONE_UA }), true);
    // Next visit = fresh in-memory state → shows again.
    assert.equal(shouldShowDownloadCard({ ...base, dismissedThisVisit: false }), true);
  });

  it('Later hides it for this visit only', () => {
    assert.equal(shouldShowDownloadCard({ ...base, dismissedThisVisit: true }), false);
  });

  it('never shows inside the installed app or PWA standalone', () => {
    assert.equal(shouldShowDownloadCard({ ...base, isNative: true }), false);
    assert.equal(shouldShowDownloadCard({ ...base, isStandalone: true }), false);
  });

  it('never shows on desktop web', () => {
    assert.equal(
      shouldShowDownloadCard({ ...base, userAgent: DESKTOP_UA, viewportWidth: 1440, maxTouchPoints: 0 }),
      false,
    );
    assert.equal(
      shouldShowDownloadCard({ ...base, userAgent: DESKTOP_UA, viewportWidth: 1440, maxTouchPoints: 10 }),
      false,
      'touch-capable laptop at desktop width stays excluded',
    );
  });

  it('touch device at phone width with a desktop-class UA still counts as mobile web', () => {
    assert.equal(
      shouldShowDownloadCard({ ...base, userAgent: DESKTOP_UA, viewportWidth: 768, maxTouchPoints: 5 }),
      true,
    );
  });
});

describe('version compare', () => {
  it('parses and compares semver-ish versions', () => {
    assert.deepEqual(parseVersion('1.2.3'), [1, 2, 3, 0]);
    assert.deepEqual(parseVersion('v1.2'), [1, 2, 0, 0]);
    assert.equal(parseVersion('1.2.x'), null);
    assert.equal(parseVersion(''), null);
    assert.equal(parseVersion(12), null);
    assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
    assert.equal(compareVersions('1.0.0', '1.1.0'), -1);
    assert.equal(compareVersions('2.0', '1.9.9'), 1);
    assert.equal(compareVersions('junk', '1.0.0'), null);
  });
});

describe('force update', () => {
  const config = parseVersionConfig({ minVersion: '1.1.0', downloadUrl: '/api/download-apk' });

  it('validates the remote config shape', () => {
    assert.deepEqual(config, { minVersion: '1.1.0', downloadUrl: '/api/download-apk' });
    assert.equal(parseVersionConfig(null), null);
    assert.equal(parseVersionConfig({ minVersion: 'soon', downloadUrl: '/x' }), null);
    assert.equal(parseVersionConfig({ minVersion: '1.1.0' }), null);
    assert.equal(parseVersionConfig({ minVersion: '1.1.0', downloadUrl: 'javascript:alert(1)' }), null);
    assert.equal(parseVersionConfig({ minVersion: '1.1.0', downloadUrl: 'http://example.com/a.apk' }), null);
    assert.ok(parseVersionConfig({ minVersion: '1.1.0', downloadUrl: 'https://example.com/a.apk' }));
  });

  it('forces only inside the app below minVersion; everything else fails open', () => {
    assert.equal(shouldForceUpdate({ isNative: true, installedVersion: '1.0.0', config }), true);
    assert.equal(shouldForceUpdate({ isNative: true, installedVersion: '1.1.0', config }), false);
    assert.equal(shouldForceUpdate({ isNative: true, installedVersion: '1.2.0', config }), false);
    assert.equal(shouldForceUpdate({ isNative: false, installedVersion: '1.0.0', config }), false, 'web never force-blocks');
    assert.equal(shouldForceUpdate({ isNative: true, installedVersion: 'unknown', config }), false);
    assert.equal(shouldForceUpdate({ isNative: true, installedVersion: '1.0.0', config: null }), false);
  });
});

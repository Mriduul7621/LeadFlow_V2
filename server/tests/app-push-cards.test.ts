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
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  compareVersions,
  parseVersion,
  parseVersionConfig,
  shouldForceUpdate,
  shouldShowDownloadCard,
  type DownloadCardVisibility,
} from '../../src/design/appCards';
import {
  clearHubEmbeddedSession,
  isHubEmbeddedSession,
  markHubEmbeddedSession,
  type SessionStorageLike,
} from '../../src/modules/auth/services/hubEntry';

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

  it('embedded via Agent Hub never shows the download card (Hub owns updating)', () => {
    assert.equal(shouldShowDownloadCard({ ...base, embeddedHub: true }), false);
    assert.equal(
      shouldShowDownloadCard({ ...base, userAgent: IPHONE_UA, embeddedHub: true }),
      false,
    );
    // Standalone (no embedded signal) is unchanged.
    assert.equal(shouldShowDownloadCard({ ...base, embeddedHub: false }), true);
    assert.equal(shouldShowDownloadCard(base), true);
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

  it('embedded via Agent Hub never force-blocks, even below minVersion in-app', () => {
    assert.equal(
      shouldForceUpdate({ isNative: true, installedVersion: '1.0.0', config, embeddedHub: true }),
      false,
    );
    // Standalone in-app below minVersion still forces.
    assert.equal(
      shouldForceUpdate({ isNative: true, installedVersion: '1.0.0', config, embeddedHub: false }),
      true,
    );
  });
});

describe('hub embedded-session marker', () => {
  function fakeStorage(): SessionStorageLike & { map: Map<string, string> } {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
    };
  }

  it('marks, reads back, and clears within one browser session', () => {
    const storage = fakeStorage();
    assert.equal(isHubEmbeddedSession(storage), false);
    markHubEmbeddedSession(storage);
    assert.equal(isHubEmbeddedSession(storage), true);
    clearHubEmbeddedSession(storage);
    assert.equal(isHubEmbeddedSession(storage), false);
  });

  it('does not leak into a fresh standalone session', () => {
    const embeddedSession = fakeStorage();
    markHubEmbeddedSession(embeddedSession);
    // A later direct open is a new browser session: empty
    // sessionStorage, so the cards show again per policy — even
    // though a persisted hub-entry token may be restored.
    const freshStandaloneSession = fakeStorage();
    assert.equal(isHubEmbeddedSession(freshStandaloneSession), false);
    assert.equal(
      shouldShowDownloadCard({ ...base, embeddedHub: isHubEmbeddedSession(freshStandaloneSession) }),
      true,
    );
    assert.equal(
      shouldShowDownloadCard({ ...base, embeddedHub: isHubEmbeddedSession(embeddedSession) }),
      false,
    );
  });

  it('fails open when storage is unavailable', () => {
    assert.equal(isHubEmbeddedSession(null), false);
    markHubEmbeddedSession(null);
    clearHubEmbeddedSession(null);
    const throwing: SessionStorageLike = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    assert.equal(isHubEmbeddedSession(throwing), false);
    markHubEmbeddedSession(throwing);
    clearHubEmbeddedSession(throwing);
  });
});

describe('embedded suppression wiring (source pins)', () => {
  const read = (rel: string) =>
    readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

  it('App marks the embedded session synchronously on Hub hand-off arrival', () => {
    const app = read('src/App.tsx');
    assert.ok(app.includes('markHubEmbeddedSession()'), 'hubToken arrival marks embedded session');
  });

  it('authStore marks embedded on a hub-entry session, never clears on reissue', () => {
    const store = read('src/modules/auth/store/authStore.ts');
    assert.ok(store.includes("readHubEntryClaims(token).entry === 'hub'"));
    assert.ok(store.includes('markHubEmbeddedSession()'));
    assert.ok(!store.includes('clearHubEmbeddedSession'), 'logout/reissue must not end embedded mode');
  });

  it('AppPushCards renders nothing and skips checks when embedded', () => {
    const cards = read('src/design/AppPushCards.tsx');
    assert.ok(cards.includes('isHubEmbeddedSession()'));
    assert.ok(cards.includes('if (embeddedHub) return null;'));
    assert.ok(cards.includes('embeddedHub,'), 'decision logic receives the embedded signal');
  });
});

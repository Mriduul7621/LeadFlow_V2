/**
 * android-download-apk-route.test.ts
 * ------------------------------------------------------------------
 * GET /api/download-apk — the Android APK download redirect route.
 *
 * The published APK carries a friendly, versioned filename
 * ("LeadFlow-V-1.0.2.3.apk" = versionName.versionCode), so the web
 * app never links to GitHub directly: the popup and the login link
 * point at this same-origin route (one constant,
 * ANDROID_APK_DOWNLOAD_URL), and the route 302-redirects to the
 * pinned asset in the `latest` release.
 *
 * The asset is PINNED in code, not resolved from the GitHub
 * Releases API: unauthenticated API calls are rate-limited per
 * shared Vercel egress IP (failure landed users on the releases
 * HTML page, which the in-app updater cannot install), and the
 * old 10-minute cache served the previous version's asset after
 * the 1.0.2 publish (2026-12-09). These tests pin the redirect
 * target, prove no network call is made, and tie the pinned asset
 * name + public/version.json minVersion to android/version.properties
 * so a version bump that forgets either fails the gate.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';

import { APK_ASSET_NAME, APK_DOWNLOAD_URL, downloadApkHandler } from '../routes/downloadApk.js';
import { ANDROID_APK_DOWNLOAD_URL } from '../../src/native/androidPromo';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string) => readFileSync(`${repoRoot}${rel}`, 'utf8');

const buildApp = () => {
  const app = express();
  app.get('/api/download-apk', downloadApkHandler);
  return app;
};

function versionProperties(): { versionCode: string; versionName: string } {
  const text = read('android/version.properties');
  const get = (key: string) => {
    const match = text.match(new RegExp(`^${key}=(.+)$`, 'm'));
    assert.ok(match, `android/version.properties carries ${key}`);
    return match[1].trim();
  };
  return { versionCode: get('versionCode'), versionName: get('versionName') };
}

describe('GET /api/download-apk', () => {
  it('302s to the pinned 1.0.2 asset, no-store, with no network call', async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('the pinned redirect must not call the network');
    }) as unknown as typeof fetch;
    try {
      const response = await request(buildApp()).get('/api/download-apk').redirects(0);
      assert.equal(response.status, 302);
      assert.equal(
        response.headers.location,
        'https://github.com/Mriduul7621/LeadFlow_V2/releases/download/latest/LeadFlow-V-1.0.2.3.apk',
        'the route serves the published 1.0.2 APK, never the previous version',
      );
      assert.equal(response.headers['cache-control'], 'no-store', 'a redirect must never be cached by the browser');
      assert.equal(fetchCalls, 0, 'no GitHub API call: no rate limit, no stale cache');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('the pinned asset name matches android/version.properties', () => {
    const { versionCode, versionName } = versionProperties();
    assert.equal(
      APK_ASSET_NAME,
      `LeadFlow-V-${versionName}.${versionCode}.apk`,
      'a version bump must update APK_ASSET_NAME in the same commit',
    );
    assert.ok(APK_DOWNLOAD_URL.endsWith(`/releases/download/latest/${APK_ASSET_NAME}`));
  });

  it('public/version.json forces installs below the published version', () => {
    const { versionName } = versionProperties();
    const config = JSON.parse(read('public/version.json')) as {
      minVersion?: string;
      downloadUrl?: string;
    };
    assert.equal(
      config.minVersion,
      versionName,
      'minVersion equals the published versionName, so older installs get the forced update bar',
    );
    assert.equal(config.downloadUrl, '/api/download-apk');
  });

  it('the route is registered on both entrypoints, and the web constant points at it', () => {
    const apiIndex = read('api/index.ts');
    const serverTs = read('server.ts');
    assert.ok(
      apiIndex.includes("app.get('/api/download-apk', downloadApkHandler)"),
      'the Vercel entrypoint serves the route',
    );
    assert.ok(
      serverTs.includes("app.get('/api/download-apk', downloadApkHandler)"),
      'the standalone entrypoint serves the route',
    );
    assert.ok(
      apiIndex.includes("from '../server/routes/downloadApk.js'"),
      'the Vercel entrypoint imports the shared handler',
    );
    assert.ok(
      serverTs.includes("from './server/routes/downloadApk.js'"),
      'the standalone entrypoint imports the shared handler',
    );
    assert.equal(
      ANDROID_APK_DOWNLOAD_URL,
      '/api/download-apk',
      'the popup and the login link point at this route — one constant, one destination',
    );
  });
});

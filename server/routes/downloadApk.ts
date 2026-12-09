/**
 * downloadApk.ts — GET /api/download-apk, the Android APK download route.
 * ------------------------------------------------------------------
 * The APK file users download carries the app name + version
 * (Mahadi 2026-11-21): "LeadFlow-V-1.0.2.3.apk" — that's
 * versionName.versionCode (see the workflow's Publish step in
 * .github/workflows/android.yml). Because the asset name changes with
 * every version, the web app's popup and login link do NOT point at
 * GitHub directly — they point at this route (one constant,
 * ANDROID_APK_DOWNLOAD_URL in src/native/androidPromo.ts), and this
 * route 302-redirects to the pinned asset below.
 *
 * Why pinned, not resolved from the GitHub Releases API (the
 * original design): the unauthenticated API allows 60
 * requests/hour per IP and Vercel egress IPs are shared, so
 * resolution could fail into the releases-page fallback — an HTML
 * page the in-app updater cannot install — and the 10-minute
 * in-memory cache served the PREVIOUS version's asset for minutes
 * after the 1.0.2 publish (2026-12-09). The direct asset URL needs
 * no API call, no cache and no rate limit: it is correct the
 * moment this code deploys.
 *
 * Release checklist (one edit): when android/version.properties
 * bumps, update APK_ASSET_NAME here and public/version.json
 * minVersion in the same commit, AFTER the new APK is published to
 * the `latest` release. The route test pins the asset name to
 * version.properties and minVersion to versionName, so forgetting
 * either fails the gate instead of shipping a stale link.
 *
 * No database, no auth: this is a public redirect, registered
 * directly on both entrypoints (api/index.ts and server.ts) next to
 * the health/readiness endpoints — never inside the production
 * router, so it stays available on cold start without waiting for
 * DB init.
 */
import type { Request, Response } from 'express';

const REPO = 'Mriduul7621/LeadFlow_V2';

/** The published APK asset in the `latest` release — see header. */
export const APK_ASSET_NAME = 'LeadFlow-V-1.0.2.3.apk';
export const APK_DOWNLOAD_URL = `https://github.com/${REPO}/releases/download/latest/${APK_ASSET_NAME}`;

/**
 * GET /api/download-apk — 302 to the pinned APK asset. Registered
 * with app.get in both entrypoints, so non-GET methods fall
 * through to the API 404 handler like every other GET-only route.
 */
export function downloadApkHandler(_req: Request, res: Response): void {
  res.writeHead(302, { Location: APK_DOWNLOAD_URL, 'Cache-Control': 'no-store' });
  res.end();
}

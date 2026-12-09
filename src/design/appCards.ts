/**
 * appCards.ts — pure decision logic for the app-download push card
 * and the force-update card (Mahadi, 2026-12-09; same pattern on
 * Agent Hub, Learning Hub and LeadFlow).
 *
 * Rules:
 *  - Mobile-browser web open → center card pushing the app download,
 *    EVERY visit. "Later" dismisses for that visit only (in-memory);
 *    no permanent opt-out. Never inside the installed app (Capacitor
 *    native or PWA standalone), never on desktop web.
 *  - Force update: inside the installed app, when the native version
 *    is below the remote config's minVersion, a blocking card with
 *    no dismiss — it clears only after updating. On web the download
 *    card already covers it (fresh install = latest).
 *  - Embedded via Agent Hub (Mahadi update policy, 2026-12-09):
 *    NEITHER card shows — update push reaches LeadFlow only through
 *    the Hub, so the Hub owns updating in embedded mode. Standalone
 *    behaviour is unchanged. The embedded signal is the
 *    session-scoped marker in modules/auth/services/hubEntry.ts.
 *
 * Deliberately free of React/Capacitor imports so node:test can pin
 * the logic (server/tests/app-push-cards.test.ts). Components pass
 * the platform facts in.
 */

export interface DownloadCardVisibility {
  userAgent: string;
  /** Capacitor.isNativePlatform() — true inside the installed app. */
  isNative: boolean;
  /** PWA standalone display-mode (installed web app). */
  isStandalone: boolean;
  /** Viewport width in px (0 when unknown). */
  viewportWidth: number;
  /** navigator.maxTouchPoints (0 when unknown). */
  maxTouchPoints: number;
  /** Dismissed with "Later" during THIS visit (in-memory only). */
  dismissedThisVisit: boolean;
  /** Entered embedded via Agent Hub — Hub owns updating, no card. */
  embeddedHub?: boolean;
}

/** True for phone/tablet browsers (Android, iPhone, iPad, generic Mobile). */
export function isMobileBrowser(userAgent: string): boolean {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent);
}

export function shouldShowDownloadCard(v: DownloadCardVisibility): boolean {
  if (v.embeddedHub) return false;
  if (v.isNative || v.isStandalone) return false;
  if (v.dismissedThisVisit) return false;
  if (isMobileBrowser(v.userAgent)) return true;
  // Touch device at a phone-sized viewport (e.g. a tablet in portrait
  // with a desktop-class UA) still counts as mobile web; a desktop
  // browser (wide viewport, no touch) never sees the card.
  return v.maxTouchPoints > 0 && v.viewportWidth > 0 && v.viewportWidth <= 820;
}

/** Parse "1.2.3" / "1.2" / "v1.2.3" into numeric parts; null if invalid. */
export function parseVersion(raw: unknown): number[] | null {
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?$/);
  if (!m) return null;
  return [m[1], m[2] ?? '0', m[3] ?? '0', m[4] ?? '0'].map(Number);
}

/** -1 / 0 / 1 semver-ish compare; null when either side is unparseable. */
export function compareVersions(a: unknown, b: unknown): number | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 4; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

export interface VersionConfig {
  minVersion: string;
  downloadUrl: string;
}

/**
 * Validate the remote version config shape before enforcing anything.
 * A typo'd config must never lock users out: anything unexpected
 * returns null and the caller fails open.
 */
export function parseVersionConfig(raw: unknown): VersionConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const cfg = raw as Record<string, unknown>;
  if (!parseVersion(cfg.minVersion)) return null;
  if (typeof cfg.downloadUrl !== 'string') return null;
  const url = cfg.downloadUrl.trim();
  // Same-origin path or an https URL only — never javascript:/data:.
  if (!url.startsWith('/') && !/^https:\/\//i.test(url)) return null;
  return { minVersion: String(cfg.minVersion).trim(), downloadUrl: url };
}

/**
 * Force-update decision: only inside the installed app, only when
 * both versions parse and the installed one is strictly below the
 * minimum. Every other combination (web, unknown version, bad
 * config) fails open.
 */
export function shouldForceUpdate(input: {
  isNative: boolean;
  installedVersion: unknown;
  config: VersionConfig | null;
  /** Entered embedded via Agent Hub — Hub owns updating, no card. */
  embeddedHub?: boolean;
}): boolean {
  if (input.embeddedHub) return false;
  if (!input.isNative || !input.config) return false;
  const cmp = compareVersions(input.installedVersion, input.config.minVersion);
  return cmp !== null && cmp < 0;
}

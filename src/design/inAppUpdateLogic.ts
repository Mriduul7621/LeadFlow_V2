/**
 * inAppUpdateLogic.ts — pure helpers for the standalone in-app
 * update bottom bar (Mahadi, 2026-12-09; ported from Agent Hub
 * commit 63a2ad7). Free of React/Capacitor imports so node:test
 * can pin the state machine (server/tests/inapp-update.test.ts).
 * The native bridge lives in ./inAppUpdate.ts.
 */

export interface DownloadProgress {
  downloaded: number;
  total: number;
  /** 0–100, or -1 when the server sent no Content-Length. */
  percent: number;
}

export type UpdatePhase =
  | 'idle'
  | 'downloading'
  | 'ready'
  | 'needs-permission'
  | 'installing'
  | 'error';

/** Clamp a progress percent for display (unknown total → null). */
export function displayPercent(p: DownloadProgress | null): number | null {
  if (!p || p.percent < 0) return null;
  return Math.min(100, Math.max(0, Math.round(p.percent)));
}

/** Human size like "3.4 MB" for the progress line. */
export function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The native downloader requires an absolute https URL, but the
 * version config carries the same-origin path "/api/download-apk"
 * (the 302 route to the latest GitHub Release APK). Resolve it
 * against the shell's origin — the remote-load app runs on the
 * production https origin. Anything that does not end up https
 * returns null and the caller keeps the plain link behaviour.
 */
export function resolveUpdateUrl(downloadUrl: string, origin: string): string | null {
  try {
    const url = new URL(downloadUrl, origin);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export type UpdateBarAction = 'update' | 'install' | 'retry' | null;

export interface UpdateBarView {
  /** Which title line the bar shows. */
  title: 'available' | 'downloading' | 'complete';
  /** Secondary line under the title, if any. */
  note: 'allow-install' | 'failed' | null;
  showProgress: boolean;
  /** 0–100 for the progress fill; null = indeterminate. */
  percent: number | null;
  /** Button offered in this phase (null while downloading). */
  action: UpdateBarAction;
  /** Check icon once the download is on the device. */
  downloaded: boolean;
}

/**
 * Bottom-bar state machine (Messenger-style): Update available →
 * downloading % → Download complete + Install. needs-permission
 * and installing keep the Install action (the user returns from
 * the system setting / installer and taps again); error offers
 * retry. The bar is blocking in every phase — no dismiss.
 */
export function updateBarView(
  phase: UpdatePhase,
  progress: DownloadProgress | null,
): UpdateBarView {
  switch (phase) {
    case 'downloading':
      return {
        title: 'downloading',
        note: null,
        showProgress: true,
        percent: displayPercent(progress),
        action: null,
        downloaded: false,
      };
    case 'ready':
    case 'installing':
      return {
        title: 'complete',
        note: null,
        showProgress: false,
        percent: 100,
        action: 'install',
        downloaded: true,
      };
    case 'needs-permission':
      return {
        title: 'available',
        note: 'allow-install',
        showProgress: false,
        percent: 100,
        action: 'install',
        downloaded: true,
      };
    case 'error':
      return {
        title: 'available',
        note: 'failed',
        showProgress: false,
        percent: null,
        action: 'retry',
        downloaded: false,
      };
    case 'idle':
    default:
      return {
        title: 'available',
        note: null,
        showProgress: false,
        percent: null,
        action: 'update',
        downloaded: false,
      };
  }
}

/**
 * In-app update flow (Mahadi, 2026-12-09 — like Messenger/
 * Facebook; ported from Agent Hub commit 63a2ad7): the bottom
 * bar's Update button downloads the APK inside the app with a
 * progress fill; when complete the button becomes Install and
 * tapping it opens the Android system installer.
 *
 * Native side: AppUpdaterPlugin
 * (android/app/src/main/java/com/shantalife/leadflow/
 * AppUpdaterPlugin.java) — download with progress events +
 * FileProvider install intent. Android always shows its own
 * install confirmation, and the first time the user must allow
 * "install unknown apps" for LeadFlow; the plugin opens that
 * setting and the bar explains.
 *
 * Standalone app only: embedded Hub mode never reaches here
 * (AppPushCards returns null on the lf-hub-embedded-session
 * marker — the Hub owns updating), and web/PWA keeps the plain
 * browser download link. Pure helpers: ./inAppUpdateLogic.ts.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { DownloadProgress } from './inAppUpdateLogic';

export type { DownloadProgress, UpdatePhase } from './inAppUpdateLogic';
export {
  displayPercent,
  formatMb,
  resolveUpdateUrl,
  updateBarView,
} from './inAppUpdateLogic';

interface AppUpdaterPlugin {
  getState(): Promise<{ canInstall: boolean; downloaded: boolean; sizeBytes: number }>;
  download(options: { url: string }): Promise<{ sizeBytes: number }>;
  install(): Promise<{ needsPermission: boolean }>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (event: DownloadProgress) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

const AppUpdater = registerPlugin<AppUpdaterPlugin>('AppUpdater');

/** True when the native in-app updater can run (Android shell). */
export function inAppUpdateAvailable(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

/** Download the APK in-app, reporting progress. Throws on failure. */
export async function downloadUpdate(
  url: string,
  onProgress: (p: DownloadProgress) => void,
): Promise<void> {
  const handle = await AppUpdater.addListener('downloadProgress', onProgress);
  try {
    await AppUpdater.download({ url });
  } finally {
    await handle.remove().catch(() => undefined);
  }
}

/**
 * Trigger the system installer. Returns 'needs-permission' when
 * Android sent the user to the install-unknown-apps setting
 * first (they tap Install again after allowing).
 */
export async function installUpdate(): Promise<'installing' | 'needs-permission'> {
  const res = await AppUpdater.install();
  return res.needsPermission ? 'needs-permission' : 'installing';
}

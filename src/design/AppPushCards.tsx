import React from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { Download, RefreshCw, CheckCircle2 } from 'lucide-react';
import { useTranslation } from '../modules/shared/utils/translations';
import { ANDROID_APK_DOWNLOAD_URL } from '../native/androidPromo';
import {
  parseVersionConfig,
  shouldForceUpdate,
  shouldShowDownloadCard,
  type VersionConfig,
} from './appCards';
import { isHubEmbeddedSession } from '../modules/auth/services/hubEntry';
import {
  downloadUpdate,
  inAppUpdateAvailable,
  installUpdate,
  resolveUpdateUrl,
  updateBarView,
  type DownloadProgress,
  type UpdatePhase,
} from './inAppUpdate';

/**
 * AppPushCards — the two minimal center cards (Mahadi, 2026-12-09;
 * same on Agent Hub / Learning Hub / LeadFlow):
 *
 *  1. Mobile-web download push: icon + "Get the LeadFlow App" +
 *     orange Download button + small "Later". Every mobile-web
 *     visit; Later dismisses this visit only. Never in the
 *     installed app, never on desktop.
 *  2. Force update: Messenger-style bottom bar — "Update
 *     available" + Update button → in-app download progress % →
 *     "Download complete" + Install button → system installer
 *     (Mahadi, 2026-12-09; ported from Agent Hub 63a2ad7). No
 *     dismiss; it clears only after updating. Inside the
 *     installed app only, driven by the remote min-version
 *     config at /version.json (public/version.json — Mahadi
 *     edits minVersion + downloadUrl there; see
 *     docs/APP_UPDATE.md). Bad config / fetch failure fails open
 *     and retries next launch. Without the native updater
 *     plugin (older APK, iOS, browser) the bar's button keeps
 *     the plain download-link behaviour.
 *
 * Decision logic lives in ./appCards.ts (unit-tested).
 *
 * Embedded via Agent Hub (Mahadi update policy, 2026-12-09):
 * neither card renders — update push reaches LeadFlow only
 * through the Hub. Signal: the session-scoped marker in
 * modules/auth/services/hubEntry.ts, read once at mount (a Hub
 * hand-off is a full navigation, so the marker is already set).
 */
export default function AppPushCards() {
  const { t } = useTranslation();
  const [embeddedHub] = React.useState(() => isHubEmbeddedSession());
  const [laterClicked, setLaterClicked] = React.useState(false);
  const [showDownload, setShowDownload] = React.useState(false);
  const [forceConfig, setForceConfig] = React.useState<VersionConfig | null>(null);

  React.useEffect(() => {
    if (embeddedHub) return;
    const isNative = Capacitor.isNativePlatform();
    if (isNative) {
      // Force-update check (installed app only).
      let cancelled = false;
      (async () => {
        try {
          const [info, res] = await Promise.all([
            CapacitorApp.getInfo(),
            fetch('/version.json', { cache: 'no-store' }),
          ]);
          if (!res.ok) return;
          const config = parseVersionConfig(await res.json());
          if (!cancelled && shouldForceUpdate({ isNative, installedVersion: info.version, config, embeddedHub })) {
            setForceConfig(config);
          }
        } catch {
          // Fail open: a network/config hiccup never locks anyone out;
          // the check retries on the next launch.
        }
      })();
      return () => {
        cancelled = true;
      };
    }
    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const show = shouldShowDownloadCard({
      userAgent: navigator.userAgent,
      isNative,
      isStandalone: Boolean(standalone),
      viewportWidth: window.innerWidth,
      maxTouchPoints: navigator.maxTouchPoints ?? 0,
      dismissedThisVisit: false,
      embeddedHub,
    });
    if (!show) return;
    const timer = window.setTimeout(() => setShowDownload(true), 600);
    return () => window.clearTimeout(timer);
    // embeddedHub is read once at mount (Hub hand-off = full navigation).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (embeddedHub) return null;

  if (forceConfig) {
    return <ForceUpdateBar config={forceConfig} />;
  }

  if (!showDownload || laterClicked) return null;

  return (
    <div className="lf-push-overlay" role="dialog" aria-modal="true" aria-labelledby="lf-download-title">
      <div className="lf-push-card">
        <div className="lf-push-icon" aria-hidden="true">
          <Download strokeWidth={2.4} />
        </div>
        <h2 id="lf-download-title">{t('getLeadFlowApp')}</h2>
        <a className="lf-push-button" href={ANDROID_APK_DOWNLOAD_URL}>
          {t('downloadApp')}
        </a>
        <button type="button" className="lf-push-later" onClick={() => setLaterClicked(true)}>
          {t('later')}
        </button>
      </div>
    </div>
  );
}

/**
 * Force-update bottom bar (Mahadi, 2026-12-09): slim Messenger/
 * Facebook-style bar over a dimmed app, blocking with no dismiss
 * — it clears only after updating. Update downloads the APK
 * in-app with progress; then the action becomes Install and opens
 * the system installer. Without the native plugin (older APK /
 * non-Android) the action is the plain download link, exactly as
 * the old center card behaved. Embedded Hub mode never renders
 * this (parent returns null on the embedded marker).
 */
function ForceUpdateBar({ config }: { config: VersionConfig }) {
  const { t } = useTranslation();
  const [phase, setPhase] = React.useState<UpdatePhase>('idle');
  const [progress, setProgress] = React.useState<DownloadProgress | null>(null);
  const downloadUrl = resolveUpdateUrl(config.downloadUrl, window.location.origin);
  const native = inAppUpdateAvailable() && downloadUrl !== null;
  const view = updateBarView(phase, progress);

  const startDownload = async () => {
    if (!downloadUrl) return;
    setPhase('downloading');
    setProgress(null);
    try {
      await downloadUpdate(downloadUrl, setProgress);
      setPhase('ready');
    } catch {
      setPhase('error');
    }
  };

  const startInstall = async () => {
    try {
      const res = await installUpdate();
      setPhase(res === 'needs-permission' ? 'needs-permission' : 'installing');
    } catch {
      setPhase('error');
    }
  };

  const title =
    view.title === 'downloading'
      ? `${t('updateDownloading')}${view.percent !== null ? ` ${view.percent}%` : ''}`
      : view.title === 'complete'
        ? t('updateComplete')
        : t('updateAvailable');

  return (
    <div className="lf-update-overlay" role="alertdialog" aria-modal="true" aria-label={t('updateAvailable')}>
      <div className="lf-update-bar-wrap">
        <div className="lf-update-bar">
          <div className="lf-update-row">
            <span className="lf-update-icon" aria-hidden="true">
              {view.downloaded ? <CheckCircle2 strokeWidth={2.2} /> : <RefreshCw strokeWidth={2.2} />}
            </span>
            <div className="lf-update-text">
              <p className="lf-update-title">{title}</p>
              {view.showProgress ? (
                <div
                  className="lf-update-progress"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={view.percent ?? undefined}
                >
                  <div
                    className="lf-update-progress-fill"
                    style={{ width: view.percent === null ? '35%' : `${view.percent}%` }}
                  />
                </div>
              ) : view.note === 'allow-install' ? (
                <p className="lf-update-note">{t('updateAllowInstall')}</p>
              ) : view.note === 'failed' ? (
                <p className="lf-update-note">{t('updateDownloadFailed')}</p>
              ) : null}
            </div>
            {!native ? (
              <a className="lf-update-action" href={config.downloadUrl}>
                {t('updateAction')}
              </a>
            ) : view.action === 'install' ? (
              <button type="button" className="lf-update-action" onClick={() => void startInstall()}>
                {t('updateInstall')}
              </button>
            ) : view.action !== null ? (
              <button type="button" className="lf-update-action" onClick={() => void startDownload()}>
                {view.action === 'retry' ? t('updateRetry') : t('updateAction')}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

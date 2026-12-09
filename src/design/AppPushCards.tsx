import React from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { Download, RefreshCw } from 'lucide-react';
import { useTranslation } from '../modules/shared/utils/translations';
import { ANDROID_APK_DOWNLOAD_URL } from '../native/androidPromo';
import {
  parseVersionConfig,
  shouldForceUpdate,
  shouldShowDownloadCard,
  type VersionConfig,
} from './appCards';
import { isHubEmbeddedSession } from '../modules/auth/services/hubEntry';

/**
 * AppPushCards — the two minimal center cards (Mahadi, 2026-12-09;
 * same on Agent Hub / Learning Hub / LeadFlow):
 *
 *  1. Mobile-web download push: icon + "Get the LeadFlow App" +
 *     orange Download button + small "Later". Every mobile-web
 *     visit; Later dismisses this visit only. Never in the
 *     installed app, never on desktop.
 *  2. Force update: icon + "Update Required" + "Update Now", no
 *     dismiss. Inside the installed app only, driven by the remote
 *     min-version config at /version.json (public/version.json —
 *     Mahadi edits minVersion + downloadUrl there; see
 *     docs/APP_UPDATE.md). Bad config / fetch failure fails open
 *     and retries next launch.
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
    return (
      <div className="lf-push-overlay" role="alertdialog" aria-modal="true" aria-labelledby="lf-update-title">
        <div className="lf-push-card">
          <div className="lf-push-icon lf-push-icon--olive" aria-hidden="true">
            <RefreshCw strokeWidth={2.2} />
          </div>
          <h2 id="lf-update-title">{t('updateRequired')}</h2>
          <a className="lf-push-button" href={forceConfig.downloadUrl}>
            {t('updateNow')}
          </a>
        </div>
      </div>
    );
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

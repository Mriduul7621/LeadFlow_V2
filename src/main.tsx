import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { installAuthenticatedFetch } from './lib/apiClient';
import { installGlobalChunkRecovery } from './utils/chunkRecovery';
import { installUpdateVisibility } from './utils/chunkRecovery';
import { registerPushServiceWorker } from './modules/notifications/services/pushService';
import { installFollowUpOutboxSync } from './modules/leads/services/followUpSync';
import { initAndroidBackButton } from './native/backButton';
import { initPushNotifications } from './native/pushNotifications';
import { initTheme } from './design/theme';

initTheme();
installAuthenticatedFetch();

// Android back button (Capacitor shell only — inert in the browser):
// walks router history, exits only at the app root.
initAndroidBackButton();

// FCM push notifications (Capacitor shell only — inert in the
// browser): subscribes the device to the user's topic on sign-in,
// unsubscribes on sign-out, routes taps in-app. The Web Push
// opt-in cannot work inside a WebView (no PushManager) — FCM is
// the installed app's only push surface.
initPushNotifications();

// Web Push reminders (public/sw.js): registration only — permission is
// requested solely from the explicit opt-in toggle in Profile settings,
// never here. Fire-and-forget; the helper swallows every failure so app
// boot can never break on it (including inside the Capacitor shell,
// where push is unsupported and this is a no-op in practice).
void registerPushServiceWorker();

// Offline follow-up outbox: install the flush triggers (app start,
// `online`, visibility return, fresh login). Flushing is a no-op when
// the signed-in user has nothing queued.
installFollowUpOutboxSync();

// Safety net for stale-dynamic-chunk failures that never reach a React
// error boundary (stale entry script / modulepreload on a hard load with
// a cached index.html, imports outside the route tree). One guarded
// reload, cooldown-protected — see utils/chunkRecovery.ts.
installGlobalChunkRecovery();

// Self-reload on a new deployment (Mahadi 2026-12-10): an open
// session notices the new version and reloads itself — no cache
// clearing to see a change.
installUpdateVisibility();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

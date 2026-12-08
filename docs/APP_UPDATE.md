# App download push + force update (Mahadi, 2026-12-09)

Same pattern on Agent Hub, Learning Hub and LeadFlow.

## Mobile-web download card
Opening LeadFlow in a mobile browser shows a minimal center card
(icon + "Get the LeadFlow App" + Download App + small "Later") on
EVERY visit. "Later" dismisses that visit only. It never shows
inside the installed app (Capacitor / PWA standalone) or on desktop.
Logic: `src/design/appCards.ts`, UI: `src/design/AppPushCards.tsx`.

## Force update (installed app)
When the installed app's version is below `minVersion`, a blocking
"Update Required" card appears with no dismiss; it clears only
after updating.

**To force an update, edit `public/version.json`** (deployed with
the web app, fetched fresh on every app launch):

```json
{ "minVersion": "1.1.0", "downloadUrl": "/api/download-apk" }
```

- `minVersion`: oldest allowed app version (compare with
  `android/version.properties` versionName).
- `downloadUrl`: same-origin path or https URL for the new APK.
- A malformed config fails open (nobody is locked out) and the
  check retries next launch. On web, downloading always installs
  the latest, so no force card is needed there.

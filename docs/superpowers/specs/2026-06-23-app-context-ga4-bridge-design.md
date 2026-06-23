# App Context → Web → GA4 Bridge — Design

> **Status:** Approved design. Next step: writing-plans → implementation.
> **Repos involved:** `recipio-app` (RN sender, branch `master`), `Capstone-frontend` (web receiver, branch `feature/17`).

## Goal

Send native-only context (app version, platform, OS, device model, push permission, locale)
from the React Native shell into the WebView, and have the web set it as GA4 **user
properties** so every existing web GA4 event is enriched with app context. No second
analytics SDK in the app; the web keeps sole ownership of GA4.

## Why this architecture (not "fire from app directly")

This app is a thin WebView shell. ~95% of user behavior happens inside the WebView, which
the native layer cannot observe. The web already owns GA4 (`@next/third-parties`
`<GoogleAnalytics>`, `sendGAEvent`, tracking-test convention). Firing GA4 from the app would
mean a second SDK (Firebase), bundle bloat, and double-counting against the web property.

The bridge cost is negligible: one small `postMessage`-style injection per WebView load.
The app contributes only what the web *cannot* know — native context — and the web attaches
it to all events via `gtag('set', 'user_properties', …)`.

## Data payload — `APP_CONTEXT`

Single app→web message, same bridge mechanism as `KEYBOARD_STATE`.

```ts
type AppContextPayload = {
  v: 1;
  isNativeApp: true;
  appVersion: string;        // Constants.expoConfig?.version ?? "unknown"
  platform: "ios" | "android";
  osVersion: string;         // Device.osVersion ?? ""
  deviceModel: string;       // Device.modelName ?? ""
  pushPermission: "granted" | "denied" | "not_determined";
  locale: string;            // Intl.DateTimeFormat().resolvedOptions().locale → e.g. "ko-KR"
};
```

**Locale source decision:** `Intl` (Hermes built-in), NOT `expo-localization`. This avoids
adding a native module, so the whole feature ships with **no native rebuild** — `expo-constants`
(version), `expo-device` (model/OS), and `expo-notifications` (push permission) are already
installed. The existing iOS dev client can verify via a Metro bundle reload alone.

## RN side — `recipio-app` (branch `master`)

### `src/shared/types/bridge.ts`
- Add `"APP_CONTEXT"` to the `BridgeResponseType` union.
- Add the `AppContextPayload` type.

### New feature `src/features/analytics-bridge/` (mirrors `keyboard-bridge`)
- `lib/collectAppContext.ts` — async function returning `AppContextPayload`.
  - `appVersion`: `Constants.expoConfig?.version ?? "unknown"`
  - `platform`: `Platform.OS as "ios" | "android"`
  - `osVersion`: `Device.osVersion ?? ""`
  - `deviceModel`: `Device.modelName ?? ""`
  - `pushPermission`: reuse `getNotificationStatus()` from `@/features/push-notification`
  - `locale`: `Intl.DateTimeFormat().resolvedOptions().locale`
- `lib/useAnalyticsBridge.ts` — hook taking `sendToWebView`, returns `{ sendAppContext }`.
  Collection result is cached (collected once) so repeated sends are cheap.
- `index.ts` — public API exporting `useAnalyticsBridge`.

### `App.tsx`
- `const { sendAppContext } = useAnalyticsBridge(sendToWebView);`
- Call `sendAppContext()` inside the existing `handleWebViewLoadEnd` (same place
  `NOTIFICATION_STATUS` is sent). Sending on **every** load end is intentional — it
  self-heals after a web reload (e.g. offline recovery) because gtag's in-memory user
  properties reset on reload.

## Web side — `Capstone-frontend` (branch `feature/17`)

> Branch `feature/17` has unrelated adsense WIP uncommitted. Do NOT touch or stage those
> files. Commit only the files below, scoped by explicit pathspec.

### `src/shared/lib/bridge/types.ts`
- Add `"APP_CONTEXT"` to `AppToWebMessageType`.
- Add `AppContextPayload` type and add `{ type: "APP_CONTEXT"; payload: AppContextPayload }`
  to the `AppToWebMessage` union.
- Augment `Window` with `gtag?: (...args: unknown[]) => void`.

### New `src/shared/lib/analytics/`
- `setAnalyticsUserProperties.ts` — maps payload → GA4 user properties and calls
  `window.gtag('set', 'user_properties', {...})`. Guarded: if `typeof window.gtag !== "function"`
  (dev / non-production where `<GoogleAnalytics>` renders null), it is a no-op.
- `AppContextBridge.tsx` — `"use client"`, renders `null`. Uses
  `useAppMessageListener({ APP_CONTEXT: (p) => setAnalyticsUserProperties(p) })`.
  On mount, if `isAppWebView() === false`, sets `{ is_native_app: false }` only — so browser
  sessions are segmentable too.

### `src/app/layout.tsx`
- Mount `<AppContextBridge />` near `<GoogleAnalytics />`.

### GA4 user_properties mapping (snake_case; prefixed to avoid reserved-name collisions)
```
is_native_app, app_version, app_platform, os_version, device_model, push_permission, app_locale
```

## Timing & stability
- `APP_CONTEXT` is sent on WebView `onLoadEnd`; by then the page and the `@next/third-parties`
  gtag stub are loaded, so `window.gtag` exists in production.
- In dev, `<GoogleAnalytics>` returns null → no gtag → `setAnalyticsUserProperties` no-ops.
- Re-send is idempotent (gtag `set` overwrites).

## Testing
- **RN:** Metro bundle reload on the existing iOS dev client (no rebuild). Verify delivery via
  a web-side log and/or GA4 DebugView.
- **Web:** one unit test for `setAnalyticsUserProperties` (mock `window.gtag`, assert the
  mapping and no-op when gtag absent), following the existing `*.tracking.test.tsx` convention.

## Privacy
- No PII to GA4 (per GA4 ToS): no email, name, or precise identifiers. Only the anonymous
  context fields above.

## Out of scope (follow-ups)
- Native-only events: `push_opened`, `share_intent_opened`, `offline_screen_shown`, etc.
- Native build number (would require `expo-application`).
- Registering the user properties as custom dimensions in the GA4 admin UI (config, not code).

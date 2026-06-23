# App Context → Web → GA4 Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **Bash 실행 규칙 (필수):** 현재 프로젝트(cwd=recipio-app) 안에서는 `cd "<path>" && <cmd>` 접두사 금지. bare command로 실행(`npx tsc --noEmit` 등). 웹 레포 작업은 `git -C "<webdir>"` / `npm --prefix "<webdir>"` 같은 네이티브 디렉터리 플래그를 쓸 것.
>
> **Git 브랜치 규칙 (필수):** RN(recipio-app)은 `master`, 웹(Capstone-frontend)은 `feature/17`에서만 작업. `git checkout/switch/branch/worktree/pull/rebase/merge` 등 브랜치 상태 변경 명령 일체 금지. 다른 브랜치가 필요하면 BLOCKED로 보고.
>
> **커밋 격리 (필수):** 웹 레포 `feature/17`에는 **무관한 adsense WIP이 미커밋 상태**로 존재한다. `git add -A`/`git add .`/`git commit -a` 금지. 항상 명시적 파일 경로만 `git add <paths>` 후 `git commit -m "..." -- <같은 paths>`.

**Goal:** Send native-only context (app version, platform, OS, device model, push permission, locale) from the RN shell into the WebView, and have the web register it as GA4 user properties so all existing web GA4 events are enriched with app context.

**Architecture:** RN sends one `APP_CONTEXT` bridge message on every WebView load end (same mechanism as `KEYBOARD_STATE`). The web listens via the existing `useAppMessageListener`, maps the payload to GA4 user properties, and calls `gtag('set', 'user_properties', …)`. No second analytics SDK in the app; the web keeps sole GA4 ownership.

**Tech Stack:** RN side — React Native 0.81, Expo 54, `expo-constants`/`expo-device`/`expo-notifications` (all already installed), Hermes `Intl`. Web side — Next.js (App Router), `@next/third-parties` GoogleAnalytics, Jest 30 + Testing Library + ts-jest.

**Spec:** `docs/superpowers/specs/2026-06-23-app-context-ga4-bridge-design.md`

**Web repo absolute path (used in commands below):** `C:/Users/user/Desktop/recipio/Capstone-frontend`

---

## File Structure

**RN (recipio-app, branch `master`):**
- Modify: `src/shared/types/bridge.ts` — add `APP_CONTEXT` response type + `AppContextPayload`.
- Create: `src/features/analytics-bridge/lib/collectAppContext.ts` — gather payload.
- Create: `src/features/analytics-bridge/lib/useAnalyticsBridge.ts` — hook returning `sendAppContext()`.
- Create: `src/features/analytics-bridge/index.ts` — public API.
- Modify: `App.tsx` — wire hook + call in `handleWebViewLoadEnd`.

**Web (Capstone-frontend, branch `feature/17`):**
- Modify: `src/shared/lib/bridge/types.ts` — add `APP_CONTEXT` + `AppContextPayload` + `Window.gtag`.
- Modify: `src/shared/lib/bridge/index.ts` — export `AppContextPayload` type.
- Create: `src/shared/lib/analytics/setAnalyticsUserProperties.ts` — payload → gtag user properties.
- Create: `src/shared/lib/analytics/__tests__/setAnalyticsUserProperties.test.ts` — unit test.
- Create: `src/shared/lib/analytics/AppContextBridge.tsx` — client listener component.
- Create: `src/shared/lib/analytics/index.ts` — public API.
- Modify: `src/app/layout.tsx` — mount `<AppContextBridge />`.

> Note: RN repo has no test runner (confirmed — no Jest/vitest). RN tasks gate on `npx tsc --noEmit` + manual verification. Web repo has Jest → TDD applies to Task 5.

---

## Task 1: RN — add `APP_CONTEXT` bridge type

**Files:**
- Modify: `src/shared/types/bridge.ts`

- [ ] **Step 1: Add `APP_CONTEXT` to the `BridgeResponseType` union**

Find:
```ts
  | "AUTH_DIAG"
  | "KEYBOARD_STATE";
```
Replace with:
```ts
  | "AUTH_DIAG"
  | "KEYBOARD_STATE"
  | "APP_CONTEXT";
```

- [ ] **Step 2: Append the `AppContextPayload` type at the end of the file**

Add after the `KeyboardStatePayload` definition (end of file):
```ts

export type AppContextPayload = {
  v: 1;
  isNativeApp: true;
  appVersion: string;
  platform: "ios" | "android";
  osVersion: string;
  deviceModel: string;
  pushPermission: "granted" | "denied" | "not_determined";
  locale: string;
};
```

- [ ] **Step 3: Type-check**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add src/shared/types/bridge.ts
git commit -m "feat(types): add APP_CONTEXT bridge response type and payload" -- src/shared/types/bridge.ts
```

---

## Task 2: RN — `analytics-bridge` feature (collect + hook)

**Files:**
- Create: `src/features/analytics-bridge/lib/collectAppContext.ts`
- Create: `src/features/analytics-bridge/lib/useAnalyticsBridge.ts`
- Create: `src/features/analytics-bridge/index.ts`

- [ ] **Step 1: Create `collectAppContext.ts`**

```ts
import Constants from "expo-constants";
import * as Device from "expo-device";
import { Platform } from "react-native";

import { getNotificationStatus } from "@/features/push-notification";
import type { AppContextPayload } from "@/shared/types";

export async function collectAppContext(): Promise<AppContextPayload> {
  const pushPermission = await getNotificationStatus();

  return {
    v: 1,
    isNativeApp: true,
    appVersion: Constants.expoConfig?.version ?? "unknown",
    platform: Platform.OS as "ios" | "android",
    osVersion: Device.osVersion ?? "",
    deviceModel: Device.modelName ?? "",
    pushPermission,
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
  };
}
```

- [ ] **Step 2: Create `useAnalyticsBridge.ts`**

```ts
import { useCallback, useRef } from "react";

import type { AppContextPayload, BridgeResponseType } from "@/shared/types";

import { collectAppContext } from "./collectAppContext";

type Sender = <T>(type: BridgeResponseType, payload: T) => void;

export const useAnalyticsBridge = (sendToWebView: Sender) => {
  const cachedRef = useRef<AppContextPayload | null>(null);

  const sendAppContext = useCallback(async () => {
    if (!cachedRef.current) {
      cachedRef.current = await collectAppContext();
    }
    sendToWebView("APP_CONTEXT", cachedRef.current);
  }, [sendToWebView]);

  return { sendAppContext };
};
```

- [ ] **Step 3: Create `index.ts` (public API)**

```ts
export { useAnalyticsBridge } from "./lib/useAnalyticsBridge";
```

- [ ] **Step 4: Type-check**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/features/analytics-bridge
git commit -m "feat(analytics-bridge): collect native app context and expose sender hook" -- src/features/analytics-bridge
```

---

## Task 3: RN — wire `sendAppContext` into `App.tsx`

**Files:**
- Modify: `App.tsx`

- [ ] **Step 1: Add the import**

Find:
```tsx
import { useNetworkStatus } from '@/shared/lib/network';
```
Add directly below it:
```tsx
import { useAnalyticsBridge } from '@/features/analytics-bridge';
```

- [ ] **Step 2: Instantiate the hook**

Find:
```tsx
  const { isOffline, refresh: refreshNetwork } = useNetworkStatus();
```
Add directly below it:
```tsx
  const { sendAppContext } = useAnalyticsBridge(sendToWebView);
```

- [ ] **Step 3: Call it inside `handleWebViewLoadEnd`**

Find (inside `handleWebViewLoadEnd`, right after the `if (!isWebViewReadyRef.current) { … }` block closes):
```tsx
    const status = await getNotificationStatus();
```
Replace with:
```tsx
    void sendAppContext();

    const status = await getNotificationStatus();
```

- [ ] **Step 4: Type-check**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add App.tsx
git commit -m "feat(app): send APP_CONTEXT to WebView on load end" -- App.tsx
```

---

## Task 4: Web — extend bridge types

**Files:**
- Modify: `src/shared/lib/bridge/types.ts`
- Modify: `src/shared/lib/bridge/index.ts`

- [ ] **Step 1: Add `gtag` to the `Window` augmentation**

In `src/shared/lib/bridge/types.ts`, find:
```ts
declare global {
  interface Window {
    ReactNativeWebView?: {
      postMessage: (message: string) => void;
    };
  }
}
```
Replace with:
```ts
declare global {
  interface Window {
    ReactNativeWebView?: {
      postMessage: (message: string) => void;
    };
    gtag?: (...args: unknown[]) => void;
  }
}
```

- [ ] **Step 2: Add `APP_CONTEXT` to `AppToWebMessageType`**

Find:
```ts
export type AppToWebMessageType =
  | "NOTIFICATION_STATUS"
  | "AUTH_DIAG"
  | "KEYBOARD_STATE";
```
Replace with:
```ts
export type AppToWebMessageType =
  | "NOTIFICATION_STATUS"
  | "AUTH_DIAG"
  | "KEYBOARD_STATE"
  | "APP_CONTEXT";
```

- [ ] **Step 3: Add the `AppContextPayload` type**

Directly above the `AppToWebMessage` union (before `export type AppToWebMessage =`), add:
```ts
export type AppContextPayload = {
  v: 1;
  isNativeApp: true;
  appVersion: string;
  platform: "ios" | "android";
  osVersion: string;
  deviceModel: string;
  pushPermission: "granted" | "denied" | "not_determined";
  locale: string;
};

```

- [ ] **Step 4: Add `APP_CONTEXT` to the `AppToWebMessage` union**

Find:
```ts
export type AppToWebMessage =
  | { type: "NOTIFICATION_STATUS"; payload: { status: NotificationStatus } }
  | { type: "AUTH_DIAG"; payload: AuthDiagBridgePayload }
  | { type: "KEYBOARD_STATE"; payload: KeyboardStatePayload };
```
Replace with:
```ts
export type AppToWebMessage =
  | { type: "NOTIFICATION_STATUS"; payload: { status: NotificationStatus } }
  | { type: "AUTH_DIAG"; payload: AuthDiagBridgePayload }
  | { type: "KEYBOARD_STATE"; payload: KeyboardStatePayload }
  | { type: "APP_CONTEXT"; payload: AppContextPayload };
```

- [ ] **Step 5: Export `AppContextPayload` from the bridge barrel**

In `src/shared/lib/bridge/index.ts`, find:
```ts
export type {
  AppToWebMessage,
  AuthDiagBridgePayload,
  BridgeMessage,
  BridgeMessageType,
  HapticStyle,
  NotificationStatus,
} from "./types";
```
Replace with:
```ts
export type {
  AppContextPayload,
  AppToWebMessage,
  AuthDiagBridgePayload,
  BridgeMessage,
  BridgeMessageType,
  HapticStyle,
  NotificationStatus,
} from "./types";
```

- [ ] **Step 6: Type-check the web project**

Run: `npx tsc --noEmit -p "C:/Users/user/Desktop/recipio/Capstone-frontend/tsconfig.json"`
Expected: no errors.

- [ ] **Step 7: Commit (web repo, scoped pathspec)**

```bash
git -C "C:/Users/user/Desktop/recipio/Capstone-frontend" add src/shared/lib/bridge/types.ts src/shared/lib/bridge/index.ts
git -C "C:/Users/user/Desktop/recipio/Capstone-frontend" commit -m "feat(bridge): add APP_CONTEXT app-to-web message type" -- src/shared/lib/bridge/types.ts src/shared/lib/bridge/index.ts
```

---

## Task 5: Web — `setAnalyticsUserProperties` (TDD)

**Files:**
- Create: `src/shared/lib/analytics/__tests__/setAnalyticsUserProperties.test.ts`
- Create: `src/shared/lib/analytics/setAnalyticsUserProperties.ts`

- [ ] **Step 1: Write the failing test**

Create `src/shared/lib/analytics/__tests__/setAnalyticsUserProperties.test.ts`:
```ts
import type { AppContextPayload } from "@/shared/lib/bridge";

import { setAnalyticsUserProperties } from "../setAnalyticsUserProperties";

const ctx: AppContextPayload = {
  v: 1,
  isNativeApp: true,
  appVersion: "1.2.3",
  platform: "ios",
  osVersion: "17.4",
  deviceModel: "iPhone15,2",
  pushPermission: "granted",
  locale: "ko-KR",
};

describe("setAnalyticsUserProperties", () => {
  afterEach(() => {
    delete (window as { gtag?: unknown }).gtag;
  });

  it("maps AppContextPayload to GA4 user_properties via gtag('set')", () => {
    const gtag = jest.fn();
    window.gtag = gtag;

    setAnalyticsUserProperties(ctx);

    expect(gtag).toHaveBeenCalledTimes(1);
    expect(gtag).toHaveBeenCalledWith("set", "user_properties", {
      is_native_app: true,
      app_version: "1.2.3",
      app_platform: "ios",
      os_version: "17.4",
      device_model: "iPhone15,2",
      push_permission: "granted",
      app_locale: "ko-KR",
    });
  });

  it("is a no-op when window.gtag is absent", () => {
    expect(() => setAnalyticsUserProperties(ctx)).not.toThrow();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm --prefix "C:/Users/user/Desktop/recipio/Capstone-frontend" test -- src/shared/lib/analytics/__tests__/setAnalyticsUserProperties.test.ts`
Expected: FAIL — cannot find module `../setAnalyticsUserProperties`.

- [ ] **Step 3: Write the implementation**

Create `src/shared/lib/analytics/setAnalyticsUserProperties.ts`:
```ts
import type { AppContextPayload } from "@/shared/lib/bridge";

export function setAnalyticsUserProperties(ctx: AppContextPayload): void {
  if (typeof window === "undefined" || typeof window.gtag !== "function") {
    return;
  }

  window.gtag("set", "user_properties", {
    is_native_app: ctx.isNativeApp,
    app_version: ctx.appVersion,
    app_platform: ctx.platform,
    os_version: ctx.osVersion,
    device_model: ctx.deviceModel,
    push_permission: ctx.pushPermission,
    app_locale: ctx.locale,
  });
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm --prefix "C:/Users/user/Desktop/recipio/Capstone-frontend" test -- src/shared/lib/analytics/__tests__/setAnalyticsUserProperties.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit (web repo, scoped pathspec)**

```bash
git -C "C:/Users/user/Desktop/recipio/Capstone-frontend" add src/shared/lib/analytics/setAnalyticsUserProperties.ts src/shared/lib/analytics/__tests__/setAnalyticsUserProperties.test.ts
git -C "C:/Users/user/Desktop/recipio/Capstone-frontend" commit -m "feat(analytics): map app context to GA4 user properties" -- src/shared/lib/analytics/setAnalyticsUserProperties.ts src/shared/lib/analytics/__tests__/setAnalyticsUserProperties.test.ts
```

---

## Task 6: Web — `AppContextBridge` listener + mount in layout

**Files:**
- Create: `src/shared/lib/analytics/AppContextBridge.tsx`
- Create: `src/shared/lib/analytics/index.ts`
- Modify: `src/app/layout.tsx`

- [ ] **Step 1: Create `AppContextBridge.tsx`**

```tsx
"use client";

import { useEffect, useMemo } from "react";

import { isAppWebView, useAppMessageListener } from "@/shared/lib/bridge";

import { setAnalyticsUserProperties } from "./setAnalyticsUserProperties";

export function AppContextBridge() {
  const handlers = useMemo(
    () => ({
      APP_CONTEXT: (payload: Parameters<typeof setAnalyticsUserProperties>[0]) =>
        setAnalyticsUserProperties(payload),
    }),
    []
  );

  useAppMessageListener(handlers);

  // 브라우저(비앱) 세션은 APP_CONTEXT를 받지 않으므로 여기서 is_native_app=false만 세팅.
  useEffect(() => {
    if (!isAppWebView() && typeof window.gtag === "function") {
      window.gtag("set", "user_properties", { is_native_app: false });
    }
  }, []);

  return null;
}
```

- [ ] **Step 2: Create `index.ts` (public API)**

```ts
export { AppContextBridge } from "./AppContextBridge";
export { setAnalyticsUserProperties } from "./setAnalyticsUserProperties";
```

- [ ] **Step 3: Mount `<AppContextBridge />` in `layout.tsx`**

In `src/app/layout.tsx`, find:
```tsx
import GoogleAnalytics from "./GoogleAnalytics";
```
Add directly below it:
```tsx
import { AppContextBridge } from "@/shared/lib/analytics";
```

Then find:
```tsx
        <GoogleAnalytics />
      </body>
```
Replace with:
```tsx
        <GoogleAnalytics />
        <AppContextBridge />
      </body>
```

- [ ] **Step 4: Type-check the web project**

Run: `npx tsc --noEmit -p "C:/Users/user/Desktop/recipio/Capstone-frontend/tsconfig.json"`
Expected: no errors.

- [ ] **Step 5: Run the analytics tests once more (sanity)**

Run: `npm --prefix "C:/Users/user/Desktop/recipio/Capstone-frontend" test -- src/shared/lib/analytics`
Expected: PASS.

- [ ] **Step 6: Commit (web repo, scoped pathspec)**

```bash
git -C "C:/Users/user/Desktop/recipio/Capstone-frontend" add src/shared/lib/analytics/AppContextBridge.tsx src/shared/lib/analytics/index.ts src/app/layout.tsx
git -C "C:/Users/user/Desktop/recipio/Capstone-frontend" commit -m "feat(analytics): receive APP_CONTEXT and set GA4 user properties" -- src/shared/lib/analytics/AppContextBridge.tsx src/shared/lib/analytics/index.ts src/app/layout.tsx
```

---

## Task 7: Manual end-to-end verification

**Preconditions:** Existing iOS dev client (no native rebuild needed — no new native modules). Web running so the WebView loads it.

- [ ] **Step 1: Reload the RN bundle**

Run: `npx expo start --dev-client` and reload the bundle in the dev client (no rebuild).
Expected: app boots normally, WebView loads.

- [ ] **Step 2: Confirm the message is sent (RN side)**

Temporarily observe Metro logs — the existing `[Bridge]` logging is for web→app only, so to confirm app→web sending, optionally add a one-off `console.log("APP_CONTEXT sent", cachedRef.current)` inside `sendAppContext` in `useAnalyticsBridge.ts`. Remove it before finishing.
Expected: payload logged with real values (appVersion, platform "ios", osVersion, deviceModel, pushPermission, locale "ko-KR").

- [ ] **Step 3: Confirm receipt + GA4 (web side)**

Because `<GoogleAnalytics>` only renders in production (`NODE_ENV === "production"` + `NEXT_PUBLIC_GA_ID`), verify on a preview/production build using **GA4 DebugView**:
1. Open the app (WebView) pointed at a build with GA enabled.
2. In GA4 → Admin → DebugView, confirm a user with user properties `app_version`, `app_platform`, `os_version`, `device_model`, `push_permission`, `app_locale`, `is_native_app=true` appears.

For a quick local sanity check without GA, temporarily add `console.log("user_properties", ...)` inside `setAnalyticsUserProperties` before the gtag guard and confirm the handler fires with the correct mapping when opened in the dev client. Remove the log before finishing.

- [ ] **Step 4: Remove any temporary logs**

Ensure no `console.log` added during Steps 2–3 remain. Re-run `npx tsc --noEmit` (RN) and the web tests if logs were in web files.

- [ ] **Step 5: GA4 admin config (out of code, note only)**

To report on these properties, register them as **custom dimensions** (scope: User) in GA4 Admin. This is a console action, not code — note it for whoever owns the GA4 property.

---

## Out of Scope (explicit YAGNIs)
- Native-only events (`push_opened`, `share_intent_opened`, `offline_screen_shown`).
- Native build number (would require `expo-application`).
- `expo-localization` (using Hermes `Intl` to avoid a native rebuild).

## Rollback
RN: `git revert` Tasks 1–3 commits in reverse. Web: `git revert` Tasks 4–6 commits in reverse on `feature/17`. The web changes are additive (new message type + new module + one mount line); reverting the layout mount alone disables the feature web-side.

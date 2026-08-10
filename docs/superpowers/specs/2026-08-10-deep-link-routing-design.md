# Deep Link Routing (custom scheme + Universal/App Links) — Design

> **Status:** Approved design. Next step: writing-plans → implementation.
> **Repos involved:** `recipio-app` (RN shell, branch `master`), `Capstone-frontend` (serves
> `.well-known` association files, branch `main`).

## Goal

Let an incoming URL — `recipio://<path>` or `https://recipio.kr/<path>` — open the app and land
the WebView on the corresponding page. Today the app registers the `recipio` scheme but has no
router: the only `Linking` listener lives in `social-auth` and matches `auth/callback` only, so
every other deep link is logged and dropped. Cold-start links are lost entirely because
`Linking.getInitialURL()` is never called.

## Why this is cheap here

This app is a WebView shell over `recipio.kr`. A conventional native app needs a URL → screen
routing table; here the web already owns routing. The app's whole job is **produce one validated
URL and hand it to the WebView**. Universal/App Links make it 1:1 — the link *is* the WebView URL.

The injection mechanism already exists and is proven: the share-intent cold-start path in
`App.tsx:39-56`. This design extracts it so deep links reuse it rather than duplicating it.

## Scope

In scope: custom scheme routing, `getInitialURL()` cold-start handling, host/path validation,
Universal Links (iOS), App Links (Android), the two web association files.

Out of scope: push-notification tap routing (push is not in use), deferred deep linking
(Branch/AppsFlyer), `intent://` fallback for in-app browsers (that is web-side code).

## Path policy — user-facing pages only

`Capstone-frontend/vercel.json` and `next.config.ts` reverse-proxy large parts of `recipio.kr`
to the backend. Those are not pages:

```
/api/*      → https://api.recipio.kr/api/*   (except /api/bff/*)
/oauth2/*   → https://api.recipio.kr/oauth2/*
/login/*    → https://api.recipio.kr/login/*
/ws/*       → websocket
/ingest/*   → PostHog
```

The entire social-login flow lives under `/api/*`:

```
start:    https://recipio.kr/api/auth/login/{google,apple,naver,kakao}?platform=app
callback: https://recipio.kr/api/auth/app-callback?code=…&diagId=…
```

Excluding `/api/*` therefore protects the whole auth flow from any chance of the OS
intercepting an auth URL and bouncing it into the app mid-login. Given the open intermittent
login-loss investigation, this exclusion is a deliberate safety margin, not just tidiness.

**Blocked prefixes (single source of truth, enforced by `resolveDeepLink`):**
`/api/`, `/oauth2/`, `/login/`, `/ws/`, `/ingest/`, `/auth/callback`.
Everything else is allowed.

`/auth/callback` is on this list for a different reason than the rest: it is not a real web page
but the normalized form of the OAuth deep link, and `social-auth` must remain its sole owner. It
is therefore blocked in JS only and is intentionally absent from the AASA exclusion list, where
the entries mirror the reverse-proxy prefixes above.

## `resolveDeepLink` — the security boundary

A pure function, no React Native imports, so it is unit-testable in plain Node.

```ts
resolveDeepLink(raw: string): string | null
```

### Normalize-then-parse

Custom schemes parse badly: `new URL('recipio://recipes/123')` yields hostname `recipes` and
pathname `/123`, and different libraries disagree. Instead, rewrite the scheme **as a string**
before parsing, so both input shapes take one identical code path:

```
recipio://recipes/123?a=1      → https://recipio.kr/recipes/123?a=1
https://recipio.kr/recipes/123 → unchanged
```

### Validation order

| # | Check | On failure |
|---|-------|-----------|
| 1 | If it starts with `recipio://`, replace that prefix with `https://recipio.kr/` | — |
| 2 | `new URL(normalized)` | `null` |
| 3 | `protocol === 'https:'` | `null` |
| 4 | `hostname === 'recipio.kr'` — exact equality (`URL` already lowercases hostname) | `null` |
| 5 | `pathname` starts with a blocked prefix | `null` |
| 6 | `pathname` contains `dataurl=`, compared case-insensitively (`URL` does **not** normalize pathname case) | `null` |
| 7 | Return `url.toString()` — `search` and `hash` preserved | — |

**Step 4 must be an exact hostname comparison.** `includes('recipio.kr')` would admit
`https://recipio.kr.evil.com`, letting any link render a phishing page inside our app chrome.
`INTERNAL_DOMAINS` in `src/shared/config/webview.ts:46` uses `includes()`; it is the WebView
navigation gate, a different and looser boundary. Do not reuse it here.

**Step 6** filters the URL `expo-share-intent`'s iOS Share Extension uses to wake the host app
(`recipio://dataUrl=<key>#<type>`, see `ShareExtensionViewController.swift:481`). Share payloads
travel via the App Group, not the URL, so the router must ignore it or it will fight the
share-intent flow on every iOS share.

`auth/callback` arrives as `recipio://auth/callback?code=…` and normalizes to
`https://recipio.kr/auth/callback?code=…`, so step 5's `/auth/callback` entry is what keeps
`social-auth` the sole owner of that path.

**Fails safe:** a hostile `recipio://evil.com/x` normalizes to `https://recipio.kr/evil.com/x` —
a 404 on our own domain, never a foreign origin.

## Structure

```
src/shared/lib/webview-entry/      NEW — entry-URL queue (shared: share intent + deep link)
    useWebViewEntry.ts
    index.ts

src/features/deep-link/            NEW
    model/resolveDeepLink.ts       pure function above
    lib/useDeepLink.ts             getInitialURL + addEventListener
    index.ts
```

FSD placement: `webview-entry` holds no business logic (it moves a string into a ref/WebView), so
it belongs in `shared/lib` next to `cookie-backup` and `console-bridge`. `deep-link` is a user
scenario, so it is a `features` slice, and it imports only from `shared`.

### `useWebViewEntry({ webViewRef })`

Extracts `isWebViewReadyRef` / `pendingShareUrlRef` from `App.tsx` verbatim, no behavior change:

- `enqueue(url)` — if the WebView has finished its first load, `injectJavaScript` a
  `window.location.href` assignment; otherwise store it in the pending ref.
- `markReady()` — called once from `onLoadEnd`; flushes any pending URL.
- Last-write-wins on the pending slot. A share intent and a deep link cannot both start a cold
  launch, and if one arrives while another is pending, the newer intent is the right target.

Two consumers today, one mechanism. Keeping the current duplicate-free is the point: two separate
pending refs would silently overwrite each other's injection.

### `useDeepLink({ onUrl })`

- On mount: `await Linking.getInitialURL()` → `resolveDeepLink` → `onUrl` if non-null.
  This is the currently-missing cold-start path. When the OS launches the app from a link, the URL
  is delivered before JS is running, so a listener registered later never sees it.
- `Linking.addEventListener('url', …)` for the warm case; remove on unmount.
- Guard against double-handling the initial URL if the listener also fires for it.

### `App.tsx`

Net shrink. The pending/ready refs and the share `useEffect` move out; wiring becomes:

```
const { enqueue, markReady } = useWebViewEntry({ webViewRef });
useDeepLink({ onUrl: enqueue });
// share intent effect now just calls enqueue(shareTargetUrl)
// handleWebViewLoadEnd calls markReady()
```

The existing `social-auth` `Linking` listener stays untouched. Two listeners coexist fine —
`social-auth` handles `auth/callback`, `deep-link` blocks it.

### Invalid-link behavior

`resolveDeepLink` returns `null` → `enqueue` is never called. Cold start therefore shows the
WebView's default `https://recipio.kr` (home); a warm app stays exactly where the user was. Both
required behaviors fall out with no explicit branch.

## Native configuration — `app.json`

```json
"ios": {
  "associatedDomains": ["applinks:recipio.kr"]
},
"android": {
  "intentFilters": [{
    "action": "VIEW",
    "autoVerify": true,
    "data": [{ "scheme": "https", "host": "recipio.kr" }],
    "category": ["BROWSABLE", "DEFAULT"]
  }]
}
```

`"scheme": "recipio"` already exists and needs no change; Expo generates the iOS
`CFBundleURLTypes` entry and the Android `VIEW`/`BROWSABLE` intent filter from it.

**Platform asymmetry, accepted:** iOS AASA supports `"exclude": true` components, so blocked
prefixes are enforced by the OS. Android intent filters have no exclusion syntax, so Android
claims the host and relies on `resolveDeepLink` step 5. The user-visible difference is that on
Android a blocked link briefly opens the app and lands on home instead of staying in the browser.

`expo-share-intent` already injects `ACTION_SEND` filters into MainActivity via its config plugin;
`intentFilters` here appends and does not conflict.

## Web association files — `Capstone-frontend` (branch `main`)

`public/.well-known/` does not exist yet and will be created. Next.js serves `public/` statically,
and `next.config.ts` rewrites do not match `/.well-known/*`, so both files are served directly.

`public/.well-known/apple-app-site-association` (no file extension):

```json
{
  "applinks": {
    "details": [
      {
        "appIDs": ["<TEAM_ID>.kr.recipio.app"],
        "components": [
          { "/": "/api/*", "exclude": true },
          { "/": "/oauth2/*", "exclude": true },
          { "/": "/login/*", "exclude": true },
          { "/": "/ws/*", "exclude": true },
          { "/": "/ingest/*", "exclude": true },
          { "/": "/*" }
        ]
      }
    ]
  }
}
```

Component order matters — first match wins, so exclusions precede the catch-all.

`public/.well-known/assetlinks.json`:

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "kr.recipio.app",
      "sha256_cert_fingerprints": ["<SHA256_FINGERPRINT>"]
    }
  }
]
```

Both must be served over HTTPS with no redirect. If the extensionless AASA file is served as
`application/octet-stream` and iOS rejects it, add a `headers()` entry in `next.config.ts` setting
`Content-Type: application/json` for `/.well-known/apple-app-site-association`. Verify the served
content type before adding this — do not add it speculatively.

## Credentials required (blocking for step 2)

| Placeholder | Source | Trap |
|---|---|---|
| `<TEAM_ID>` | Apple Developer → Membership, or `eas credentials` | — |
| `<SHA256_FINGERPRINT>` | **Play Console → Setup → App integrity → App signing key certificate** | With Play App Signing, the local keystore / EAS upload-key fingerprint is the wrong value and verification fails silently |

Files ship with placeholders; the real values are filled in before deployment.

## Rollout order

iOS fetches the AASA at **app install time**, so the association files must be live first or the
build has to be reinstalled.

```
① deploy .well-known to production recipio.kr
② app.json changes
③ EAS build
④ install and verify
```

Universal/App Links do not work in Expo Go — step 2 requires a real build. Step 1 (custom scheme)
is verifiable on the existing dev client immediately.

## Testing

**Unit — `resolveDeepLink`.** Test infrastructure does not exist in this repo yet; add
`jest` + `jest-expo` + `@types/jest`, a `test` script, and `moduleNameMapper` for the `@/*` → `src/*`
alias from `tsconfig.json`. Cases: custom scheme with path/query/hash; https passthrough; each
blocked prefix; the `dataUrl=` share-extension URL; `auth/callback`; a foreign host; the
`recipio.kr.evil.com` suffix attack; malformed input; bare `recipio://`.

**Manual — scheme (dev client):**
```
npx uri-scheme open "recipio://recipes/123" --ios
npx uri-scheme open "recipio://recipes/123" --android
```
Verify warm and cold launch, plus a blocked path landing on home.

**Manual — Universal/App Links (release build):**
```
adb shell pm get-app-links kr.recipio.app        # expect: verified
adb shell am start -a android.intent.action.VIEW -d "https://recipio.kr/recipes/123"
```
iOS: confirm Apple's CDN picked up the file at
`https://app-site-association.cdn-apple.com/a/v1/recipio.kr`, then tap a `recipio.kr` link from
Notes or Messages. Apple's CDN caches, so allow propagation time; during development enable
Settings → Developer → Associated Domains Development to bypass the CDN.

**Regression:** social login on both platforms, and a YouTube share from cold and warm start —
both share the entry queue being refactored.

## Known limitations

- `recipio://` links are unusable from third-party surfaces: no fallback when the app is absent,
  and Android in-app WebViews reject unknown schemes (`ERR_UNKNOWN_URL_SCHEME`). Universal/App
  Links solve this for `https://recipio.kr` links; the custom scheme remains an internal channel.
- Universal Links generally do not fire inside third-party in-app browsers (KakaoTalk, Instagram).
  Handling that requires an `intent://` fallback on the web side — out of scope.
- iOS remembers a per-domain "open in browser" preference if the user taps the breadcrumb in the
  top-right after a Universal Link opens the app. Only the user can undo it (long-press → Open in
  app). No app-side mitigation exists.
- Android OAuth callback (`recipio://auth/callback?code=…`) is theoretically interceptable by an
  app squatting the `recipio` scheme. Pre-existing, not introduced here; the fix is PKCE on the
  server side.

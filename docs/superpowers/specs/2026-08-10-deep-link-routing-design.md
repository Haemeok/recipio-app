# Deep Link Routing (custom scheme) — Design

> **Status:** Approved design. Next step: writing-plans → implementation.
> **Repo:** `recipio-app` (RN shell, branch `master`). No web-repo changes.
> **Driver:** App Store in-app events require a working event deep link.

## Goal

Let `recipio://<path>` open the app and land the WebView on the matching page. Today the app
registers the `recipio` scheme but has no router: the only `Linking` listener lives in
`social-auth` and matches `auth/callback` only, so every other deep link is logged and dropped.
Cold-start links are lost entirely because `Linking.getInitialURL()` is never called.

## Why now — App Store in-app events

In-app events are the immediate driver. Apple requires an event deep link, and App Store Connect
rejects a bare scheme at form validation:

```
recipio://                     ✗ "The event deep link entered is invalid"
recipio://events/world-recipes ✓
```

So a path is mandatory, and if the app does not route that path the link lands on home — which
reviewers test and can reject as not reaching the event content.

Target pages already exist on the web (`Capstone-frontend/src/app/events/`):

```
https://recipio.kr/events/world-recipes
https://recipio.kr/events/ad-free-june
```

## Why custom scheme, not Universal Links

Apple accepts either — universal links are "recommended for security", not required. For this app
the custom scheme is also the **safer review choice**: Apple rejects events whose deep link opens a
web page, and a universal link whose association is unverified falls back to Safari, hitting that
rule exactly. A custom scheme has no browser fallback, so it either opens the app or nothing.

Universal Links / App Links remain a sensible later addition (they are the only way to make
`recipio.kr` links from outside open the app), but they need `.well-known` files on the web repo,
an Apple Team ID, the Play app-signing SHA-256, and a verification pass. None of that is needed
here. See "Deferred" below.

## Scope

**In scope:** custom-scheme routing, `getInitialURL()` cold-start handling, host/path validation,
sharing the share-intent entry queue, unit tests.

**Not in scope:** Universal/App Links and the association files; push-notification tap routing
(push is not in use); deferred deep linking; `intent://` fallback for in-app browsers.

**No native configuration changes.** `"scheme": "recipio"` in `app.json:5` is already registered and
live in production — the OAuth callback (`recipio://auth/callback`) depends on it. This work is
pure JavaScript, so `app.json` is untouched and no native-config risk is introduced. A new build is
still required to ship it (`expo-updates` is not installed).

## Why this is cheap here

This app is a WebView shell over `recipio.kr`. A conventional native app needs a URL → screen
routing table; here the web already owns routing. The app's whole job is **produce one validated
URL and hand it to the WebView**.

The injection mechanism already exists and is proven: the share-intent cold-start path in
`App.tsx:39-56`. This design extracts it so deep links reuse it rather than duplicating it.

## Path policy — user-facing pages only

`Capstone-frontend/vercel.json` and `next.config.ts` reverse-proxy large parts of `recipio.kr`
to the backend. These are not pages:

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

Blocking these is a **security requirement, not tidiness**. Anyone can send the app a
`recipio://` link. Without the block, `recipio://api/auth/app-callback?code=<attacker>` would be
injected straight into the authenticated WebView — an attempt to force a session. The same
applies to any backend endpoint reachable under `/api/`.

**Blocked prefixes (single source of truth, enforced by `resolveDeepLink`):**
`/api/`, `/oauth2/`, `/login/`, `/ws/`, `/ingest/`, `/auth/callback`.
Everything else is allowed.

`/auth/callback` is blocked for a different reason: it is the normalized form of the OAuth deep
link, and `social-auth` must remain its sole owner.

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
recipio://events/world-recipes  → https://recipio.kr/events/world-recipes
https://recipio.kr/recipes/123  → unchanged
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

Two consumers, one mechanism. Two separate pending refs would silently overwrite each other's
injection.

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

## Testing

**Unit — `resolveDeepLink`.** Test infrastructure does not exist in this repo yet; add
`jest` + `jest-expo` + `@types/jest`, a `test` script, and `moduleNameMapper` for the `@/*` → `src/*`
alias from `tsconfig.json`. Cases: custom scheme with path/query/hash; the in-app event URL; https
passthrough; each blocked prefix; `recipio://api/auth/app-callback?code=x`; the `dataUrl=`
share-extension URL; a foreign host; the `recipio.kr.evil.com` suffix attack; malformed input;
bare `recipio://`.

**Manual — dev client:**
```
npx uri-scheme open "recipio://events/world-recipes" --ios
npx uri-scheme open "recipio://events/world-recipes" --android
```
Verify warm and cold launch, and that a blocked path lands on home.

**Regression:** social login on both platforms, and a YouTube share from cold and warm start —
both share the entry queue being refactored.

## App Store Connect handoff

Once shipped, set the in-app event deep link to a routed path, e.g.
`recipio://events/world-recipes`. Apple suggests verifying by pasting the URL into Notes and
tapping it.

## Deferred — Universal Links / App Links

Not needed for in-app events. Worth adding when `recipio.kr` links shared from outside (KakaoTalk,
search results, email) should open the app. Requires:

- `ios.associatedDomains: ["applinks:recipio.kr"]` and an `android.intentFilters` entry with
  `autoVerify` in `app.json` (native change → new build)
- `Capstone-frontend/public/.well-known/apple-app-site-association` with the reverse-proxy
  prefixes marked `"exclude": true` before a `/*` catch-all
- `Capstone-frontend/public/.well-known/assetlinks.json` with the **Play Console app signing key**
  SHA-256 (Setup → App integrity), not the upload key or the EAS/local keystore fingerprint
- Apple Team ID for the AASA `appIDs` entry
- Association files deployed *before* installing the build (iOS fetches the AASA at install time)
- Verification: `adb shell pm get-app-links kr.recipio.app`, and Apple's CDN copy at
  `https://app-site-association.cdn-apple.com/a/v1/recipio.kr`

Android intent filters have no path-exclusion syntax, so Android would claim the host and rely on
`resolveDeepLink` step 5 — a blocked link briefly opens the app and lands on home instead of
staying in the browser.

## Known limitations

- `recipio://` links are unusable from third-party surfaces: no fallback when the app is absent,
  and Android in-app WebViews reject unknown schemes (`ERR_UNKNOWN_URL_SCHEME`). The scheme is an
  internal channel — App Store event cards, and later push — not a shareable link format.
- Android OAuth callback (`recipio://auth/callback?code=…`) is theoretically interceptable by an
  app squatting the `recipio` scheme. Pre-existing, not introduced here; the fix is PKCE on the
  server side.

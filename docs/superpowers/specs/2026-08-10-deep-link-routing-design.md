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

## Path policy — allowlist

Anyone can send the app a `recipio://` link, and whatever this function returns is injected into
the authenticated WebView. `recipio://api/auth/app-callback?code=<attacker>` is an attempt to
force a session, so path filtering is a **security requirement, not tidiness**. The social-login
flow lives entirely under `/api/*`:

```
start:    https://recipio.kr/api/auth/login/{google,apple,naver,kakao}?platform=app
callback: https://recipio.kr/api/auth/app-callback?code=…&diagId=…
```

This started as a blocklist of the reverse-proxy prefixes (`/api`, `/oauth2`, `/login`, `/ws`,
`/ingest`). Adversarial review broke it three times — `//api` (the server 308-redirects that back
to `/api` with the query intact), `%61pi`, then `%2561pi` — each a different way around the same
list. It was replaced with an allowlist, which collapses the whole class: a disguised `/api`
simply is not `/events`.

**Allowed prefixes:** `/events`, `/recipes`, `/curation`, `/recipe-books`, `/magazine`,
`/search`, plus `/` (home). An optional `/en` or `/ja` locale prefix is stripped before the
check — the web serves localized routes, and omitting this would silently break links to English
and Japanese pages.

Everything else is rejected, including `/api`, `/oauth2`, `/login`, `/admin`, `/cart`,
`/notifications`, and `/auth/callback` (which `social-auth` must remain the sole owner of).

Adding a page to the list needs a code change and a new build. That is the cost of the approach,
accepted deliberately.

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
| 1 | If it starts with `recipio://` (case-insensitive), replace that prefix with `https://recipio.kr/` | — |
| 2 | `new URL(normalized)` | `null` |
| 3 | `protocol === 'https:'` | `null` |
| 4 | `username`, `password`, `port` all empty | `null` |
| 5 | `hostname.toLowerCase()` equals `recipio.kr` or `www.recipio.kr` — exact equality | `null` |
| 6 | Normalize the path for comparison: `decodeURIComponent` → collapse runs of `/` → lowercase; reject if decoding throws or a `.`/`..` segment survives | `null` |
| 7 | Normalized path (locale prefix stripped) matches an allowed prefix | `null` |
| 8 | `href` contains `dataurl=`, compared case-insensitively | `null` |
| 9 | Return `url.toString()` — original case, encoding, `search` and `hash` preserved | — |

**Step 5 must be an exact hostname comparison.** `includes('recipio.kr')` would admit
`https://recipio.kr.evil.com`, letting any link render a phishing page inside our app chrome.
`INTERNAL_DOMAINS` in `src/shared/config/webview.ts:46` uses `includes()`; it is the WebView
navigation gate, a different and looser boundary. Do not reuse it here. `hostname` is lowercased
explicitly because the React Native `URL` polyfill does not normalize case the way Node's does.

**Step 6 order matters.** Decode first, then collapse slashes. Reversed, `/%2f%2fapi/…` slips
through: at collapse time there is no ASCII `/` yet, and decoding afterwards leaves `//api`.

**Step 6 rejects `.`/`..` rather than resolving them.** `new URL` already resolves genuine dot
segments, so any that appear only after decoding were hidden behind `%2f` to escape an allowed
prefix — `recipio://events/..%2f..%2fapi/auth/app-callback` passes the allowlist on `/events/`
but walks up to `/api`. Legitimate links have no reason to contain them.

**Percent-encoding is decoded, not rejected.** Korean paths (`/recipes/김치찌개`) arrive as
`%EA%B9%80…`, so refusing `%` outright would break normal URLs. A malformed sequence that throws
is rejected, which also means a literal unescaped `%` in a hand-written link is refused — a
regression test pins that.

**Step 8** filters the URL `expo-share-intent`'s iOS Share Extension uses to wake the host app
(`recipio://dataUrl=<key>#<type>`, see `ShareExtensionViewController.swift:481`). Share payloads
travel via the App Group, not the URL, so the router must ignore it or it will fight the
share-intent flow on every iOS share. The allowlist already rejects the path form; the check is
kept so the interaction reads as intentional rather than accidental.

**Fails safe:** a hostile `recipio://evil.com/x` normalizes to `https://recipio.kr/evil.com/x`,
which is not an allowed prefix, so it is rejected — never a foreign origin.

## Structure

```
src/shared/lib/webview-entry/      NEW — entry-URL queue (shared: share intent + deep link)
    createEntryQueue.ts            pure state machine (testable)
    useWebViewEntry.ts             thin wrapper: injects into the WebView
    index.ts

src/features/deep-link/            NEW
    model/resolveDeepLink.ts       pure function above
    lib/useDeepLink.ts             getInitialURL + addEventListener
    index.ts
```

FSD placement: `webview-entry` holds no business logic (it moves a string into a ref/WebView), so
it belongs in `shared/lib` next to `cookie-backup` and `console-bridge`. `deep-link` is a user
scenario, so it is a `features` slice, and it imports only from `shared`.

### `createEntryQueue({ navigate })` + `useWebViewEntry({ webViewRef })`

Replaces the `isWebViewReadyRef` / `pendingShareUrlRef` pair inlined in `App.tsx`. The state
machine is a pure factory so it can be unit-tested; the hook only knows how to inject.

- `navigate(url)` returns `false` when there is no WebView to inject into.
- `enqueue(url)` — deliver immediately if ready and delivery succeeds; otherwise hold it.
- `markReady()` — called from `onLoadEnd`; delivers anything held, and **keeps holding it if
  delivery fails**.
- Last-write-wins on the single pending slot. A share intent and a deep link cannot both start a
  cold launch, and if one arrives while another is pending, the newer intent is the right target.

**`markReady` is deliberately not one-shot.** The original inline version returned early once
ready, which stranded any URL enqueued while the WebView was unmounted — `App.tsx` swaps
`MainWebView` for `OfflineScreen` whenever `isOffline` flips, and a deep link bringing the app to
the foreground is exactly when `useNetworkStatus` re-evaluates. The URL sat in the ref forever and
the user landed on home. Two regression tests pin this.

**Delivery failure must not consume the pending URL.** `onLoadEnd` also fires on a *failed* load,
so consuming first would discard a URL that was never delivered.

Two consumers, one mechanism. Two separate pending refs would silently overwrite each other's
injection.

### `useDeepLink({ onUrl })`

- On mount: `await Linking.getInitialURL()` → `resolveDeepLink` → `onUrl` if non-null.
  This is the currently-missing cold-start path. When the OS launches the app from a link, the URL
  is delivered before JS is running, so a listener registered later never sees it.
- `Linking.addEventListener('url', …)` for the warm case; remove on unmount.
- An `isActive` flag drops a `getInitialURL` promise that resolves after unmount.
- `onUrl` is held in a ref and the effect subscribes once (`[]` deps). Depending on `onUrl`
  identity would mean an inline lambda from a future caller re-runs `getInitialURL()` on every
  render, re-injecting the cold-start URL and trapping the user on that page.
- If both paths ever deliver the same URL, the cost is one duplicate navigation to a page already
  being shown, so no de-duplication is warranted.

### `App.tsx`

Net shrink. The pending/ready refs and the share `useEffect` move out; wiring becomes:

```
const { enqueue, markReady } = useWebViewEntry({ webViewRef });
useDeepLink({ onUrl: enqueue });
// share intent effect now just calls enqueue(shareTargetUrl)
// handleWebViewLoadEnd calls markReady()
```

The existing `social-auth` `Linking` listener stays untouched. Two listeners coexist fine —
`social-auth` handles `auth/callback`, and the allowlist keeps `deep-link` off it.

### Invalid-link behavior

`resolveDeepLink` returns `null` → `enqueue` is never called. Cold start therefore shows the
WebView's default `https://recipio.kr` (home); a warm app stays exactly where the user was. Both
required behaviors fall out with no explicit branch.

## Testing

**Unit — `resolveDeepLink`.** Test infrastructure did not exist in this repo; `jest` +
`jest-expo` + `@types/jest` were added with a `test` script and a `moduleNameMapper` for the
`@/*` → `src/*` alias from `tsconfig.json`. 57 cases cover each allowed prefix, locale prefixes,
query/hash preservation, Korean paths, and every bypass adversarial review produced: `//api`,
`///api`, `\api`, `..//api`, `%61pi`, `%2561pi`, `api%2fauth`, `..%2fapi`, `events/..%2f..%2fapi`,
uppercase variants, userinfo, port, and the `dataUrl=` share-extension URL in both path and query
form.

**Unit — `createEntryQueue`.** 7 cases covering ready/pending transitions, last-write-wins, no
re-injection on later loads, and the two delivery-failure regressions above. The hook itself has
no test: it would need a renderer dependency this repo does not have, which is why the state
machine was split out.

**Known limitation — the tests do not run the production `URL`.** On device, Expo installs
`whatwg-url-without-unicode` as the global `URL`; Jest resolves the non-native module and gets
Node's. Review cross-ran 43 vectors through both implementations and found no divergence in
outcome, and the one behavioral difference found earlier (Node lowercases `hostname`, the
polyfill does not) is now handled explicitly in step 5. Closing this properly means a
`setupFiles` entry pointing at `expo/src/winter/url`, which resolves under Jest but not Node.
Deferred as a follow-up, not a release blocker.

**Manual — dev client:**
```
npx uri-scheme open "recipio://events/world-recipes" --ios
npx uri-scheme open "recipio://events/world-recipes" --android
```
Verify warm and cold launch, and that a path outside the allowlist lands on home.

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

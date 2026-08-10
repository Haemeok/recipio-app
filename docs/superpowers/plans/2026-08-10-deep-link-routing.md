# Deep Link Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Route `recipio://<path>` deep links to the matching `recipio.kr` page in the WebView, so an App Store in-app event card can open the app at the event.

**Architecture:** A pure `resolveDeepLink` function normalizes `recipio://` to `https://recipio.kr/…`, validates host and path, and returns `null` for anything it will not allow. A shared entry-URL queue — extracted from the existing share-intent logic in `App.tsx` — injects the URL into the WebView, buffering it when the WebView has not finished its first load. `useDeepLink` feeds the queue from both `Linking.getInitialURL()` (cold start) and the `url` event (warm).

**Tech Stack:** Expo SDK 54, React Native 0.81, TypeScript (strict), `expo-linking`, `react-native-webview`, Jest via `jest-expo`.

**Spec:** `docs/superpowers/specs/2026-08-10-deep-link-routing-design.md`

**Branch:** `master`. Do not create, switch, or merge branches.

---

## File Structure

| Path | Responsibility |
|---|---|
| `jest.config.js` | Create. Jest preset + `@/*` alias mapping. |
| `package.json` | Modify. `test` script + dev dependencies. |
| `src/features/deep-link/model/resolveDeepLink.ts` | Create. Pure URL validation. The security boundary. |
| `src/features/deep-link/model/index.ts` | Create. Model barrel. |
| `src/features/deep-link/model/__tests__/resolveDeepLink.test.ts` | Create. Unit tests. |
| `src/features/deep-link/lib/useDeepLink.ts` | Create. `getInitialURL` + `url` listener. |
| `src/features/deep-link/index.ts` | Create. Slice public API. |
| `src/shared/lib/webview-entry/useWebViewEntry.ts` | Create. Entry-URL queue (share intent + deep link). |
| `src/shared/lib/webview-entry/index.ts` | Create. Public API. |
| `App.tsx` | Modify. Remove the inline pending-URL logic, wire the two new hooks. |

`resolveDeepLink` imports only `@/shared/config`; `useDeepLink` imports only its own model and `expo-linking`. `webview-entry` lives in `shared/lib` because it carries no business logic — it moves a string into the WebView.

---

## Task 1: Test infrastructure

There is no test setup in this repo yet. `resolveDeepLink` is the security boundary, so it needs tests.

**Files:**
- Create: `jest.config.js`
- Modify: `package.json`

- [ ] **Step 1: Install dev dependencies**

```bash
npx expo install --dev jest-expo jest @types/jest
```

If `--dev` is rejected by this CLI version, use instead:

```bash
npm install --save-dev jest-expo@~54.0.0 jest@^29.7.0 @types/jest@^29.5.14
```

Expected: `package.json` gains a `devDependencies` entry for each package. `jest-expo` must be the `54.x` line to match `expo@~54.0.31`.

- [ ] **Step 2: Create the Jest config**

Create `jest.config.js`:

```js
module.exports = {
  preset: 'jest-expo',
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  testMatch: ['**/__tests__/**/*.test.ts?(x)'],
};
```

The `moduleNameMapper` mirrors the `paths` entry in `tsconfig.json` (`"@/*": ["src/*"]`). Without it, `import … from '@/shared/config'` fails to resolve under Jest.

- [ ] **Step 3: Add the test script**

In `package.json`, add to `"scripts"`:

```json
"test": "jest"
```

- [ ] **Step 4: Verify Jest runs**

Run: `npm test`
Expected: Jest starts and exits with "No tests found" (not a config or module-resolution error).

- [ ] **Step 5: Commit**

```bash
git add jest.config.js package.json package-lock.json
git commit -m "chore(test): add jest-expo test setup" -- jest.config.js package.json package-lock.json
```

---

## Task 2: `resolveDeepLink`

**Files:**
- Create: `src/features/deep-link/model/resolveDeepLink.ts`
- Create: `src/features/deep-link/model/index.ts`
- Test: `src/features/deep-link/model/__tests__/resolveDeepLink.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/features/deep-link/model/__tests__/resolveDeepLink.test.ts`:

```ts
import { resolveDeepLink } from '../resolveDeepLink';

describe('resolveDeepLink', () => {
  describe('커스텀 스킴 정규화', () => {
    it('인앱 이벤트 딥링크를 웹 URL로 변환한다', () => {
      expect(resolveDeepLink('recipio://events/world-recipes')).toBe(
        'https://recipio.kr/events/world-recipes'
      );
    });

    it('쿼리와 해시를 보존한다', () => {
      expect(resolveDeepLink('recipio://recipes/123?from=event#steps')).toBe(
        'https://recipio.kr/recipes/123?from=event#steps'
      );
    });

    it('스킴 대소문자를 가리지 않는다', () => {
      expect(resolveDeepLink('RECIPIO://events/world-recipes')).toBe(
        'https://recipio.kr/events/world-recipes'
      );
    });

    it('경로 없는 스킴은 홈으로 해석한다', () => {
      expect(resolveDeepLink('recipio://')).toBe('https://recipio.kr/');
    });
  });

  describe('https 입력', () => {
    it('recipio.kr URL을 그대로 통과시킨다', () => {
      expect(resolveDeepLink('https://recipio.kr/recipes/123')).toBe(
        'https://recipio.kr/recipes/123'
      );
    });
  });

  describe('호스트 검증', () => {
    it('외부 호스트를 거부한다', () => {
      expect(resolveDeepLink('https://evil.com/x')).toBeNull();
    });

    it('recipio.kr 접미사 공격을 거부한다', () => {
      expect(resolveDeepLink('https://recipio.kr.evil.com/login')).toBeNull();
    });

    it('http를 거부한다', () => {
      expect(resolveDeepLink('http://recipio.kr/recipes/123')).toBeNull();
    });

    it('커스텀 스킴에 박힌 외부 호스트는 우리 도메인 경로가 되어 무해하다', () => {
      expect(resolveDeepLink('recipio://evil.com/x')).toBe(
        'https://recipio.kr/evil.com/x'
      );
    });
  });

  describe('차단 경로', () => {
    it.each([
      'recipio://api/auth/app-callback?code=attacker',
      'recipio://api',
      'recipio://oauth2/authorization/kakao',
      'recipio://login/oauth2/code/kakao',
      'recipio://ws/notifications',
      'recipio://ingest/e',
      'recipio://auth/callback?code=x',
      'https://recipio.kr/api/auth/login/google',
    ])('%s 를 거부한다', (url) => {
      expect(resolveDeepLink(url)).toBeNull();
    });

    it('앞부분만 겹치는 실제 페이지는 통과시킨다', () => {
      expect(resolveDeepLink('recipio://apiary')).toBe('https://recipio.kr/apiary');
    });
  });

  describe('공유 확장 내부 URL', () => {
    it('expo-share-intent가 앱을 깨울 때 쓰는 링크를 거부한다', () => {
      expect(resolveDeepLink('recipio://dataUrl=abc123#text')).toBeNull();
    });
  });

  describe('잘못된 입력', () => {
    it.each(['', 'not a url', 'ftp://recipio.kr/x'])('%s 를 거부한다', (url) => {
      expect(resolveDeepLink(url)).toBeNull();
    });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx jest src/features/deep-link`
Expected: FAIL — `Cannot find module '../resolveDeepLink'`.

- [ ] **Step 3: Write the implementation**

Create `src/features/deep-link/model/resolveDeepLink.ts`:

```ts
import { WEBVIEW_BASE_URL } from '@/shared/config';

const DEEP_LINK_SCHEME = 'recipio://';

// 허용 호스트는 WEBVIEW_BASE_URL 하나에서만 파생시킨다.
const ALLOWED_HOSTNAME = new URL(WEBVIEW_BASE_URL).hostname;

// recipio.kr에서 백엔드로 리버스 프록시되는 경로 + social-auth 전용 경로.
// 여기를 열어두면 recipio://api/auth/app-callback?code=... 같은 링크로
// 인증된 WebView에 세션을 강제로 밀어넣으려는 시도가 통한다.
const BLOCKED_PREFIXES = [
  '/api',
  '/oauth2',
  '/login',
  '/ws',
  '/ingest',
  '/auth/callback',
] as const;

// iOS 공유 확장(expo-share-intent)이 본체 앱을 깨울 때 쓰는 내부 URL 표식.
// 공유 데이터는 App Group으로 따로 오므로 이 URL은 라우팅 대상이 아니다.
const SHARE_EXTENSION_MARKER = 'dataurl=';

const isBlockedPath = (pathname: string): boolean =>
  BLOCKED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );

/**
 * 외부에서 들어온 딥링크를 WebView에 넣어도 되는 URL로 변환한다.
 * 허용할 수 없으면 null — 호출자는 아무 것도 하지 않는다.
 */
export const resolveDeepLink = (raw: string): string | null => {
  // recipio://a/b 를 new URL로 바로 파싱하면 'a'가 host, '/b'가 pathname으로
  // 쪼개진다. 파싱 전에 문자열로 https로 바꿔 두 입력이 같은 경로를 타게 한다.
  const normalized = raw.toLowerCase().startsWith(DEEP_LINK_SCHEME)
    ? `${WEBVIEW_BASE_URL}/${raw.slice(DEEP_LINK_SCHEME.length)}`
    : raw;

  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:') return null;

  // includes()가 아니라 정확 비교여야 한다. includes였다면
  // https://recipio.kr.evil.com 이 통과해 앱 안에서 피싱 페이지가 열린다.
  if (url.hostname !== ALLOWED_HOSTNAME) return null;

  if (isBlockedPath(url.pathname)) return null;

  // hostname과 달리 pathname은 대소문자가 보존되므로 낮춰서 비교한다.
  if (url.pathname.toLowerCase().includes(SHARE_EXTENSION_MARKER)) return null;

  return url.toString();
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx jest src/features/deep-link`
Expected: PASS, 22 tests.

- [ ] **Step 5: Create the model barrel**

Create `src/features/deep-link/model/index.ts`:

```ts
export { resolveDeepLink } from './resolveDeepLink';
```

- [ ] **Step 6: Commit**

```bash
git add src/features/deep-link/model
git commit -m "feat(deep-link): add resolveDeepLink url validation" -- src/features/deep-link/model
```

---

## Task 3: Entry-URL queue

Extracts the cold-start buffering that today lives inline in `App.tsx:37-56` so deep links and share intents share one mechanism. Two separate pending refs would silently overwrite each other.

**Files:**
- Create: `src/shared/lib/webview-entry/useWebViewEntry.ts`
- Create: `src/shared/lib/webview-entry/index.ts`

No unit test: this hook only writes to refs and calls `injectJavaScript` on a `WebView` instance. Verification is the type check in Task 6 plus the share-intent regression in Task 6.

- [ ] **Step 1: Write the hook**

Create `src/shared/lib/webview-entry/useWebViewEntry.ts`:

```ts
import { useCallback, useRef, type RefObject } from 'react';
import type { WebView } from 'react-native-webview';

interface UseWebViewEntryOptions {
  webViewRef: RefObject<WebView | null>;
}

/**
 * WebView 진입 URL 큐.
 *
 * 콜드 스타트(공유·딥링크로 앱이 켜지는 경우)에는 WebView가 아직 준비 전이라
 * injectJavaScript가 소실된다. 그래서 준비 전에 들어온 URL은 대기시켰다가
 * 첫 로드 완료 시점에 주입한다.
 *
 * 대기 슬롯은 하나이고 나중에 들어온 URL이 이긴다. 공유와 딥링크가 동시에
 * 콜드 스타트를 일으킬 수는 없고, 대기 중에 새 의도가 들어왔다면 그쪽이 정답이다.
 */
export const useWebViewEntry = ({ webViewRef }: UseWebViewEntryOptions) => {
  const isReadyRef = useRef(false);
  const pendingUrlRef = useRef<string | null>(null);

  const navigate = useCallback(
    (url: string) => {
      webViewRef.current?.injectJavaScript(
        `window.location.href = ${JSON.stringify(url)}; true;`,
      );
    },
    [webViewRef],
  );

  const enqueue = useCallback(
    (url: string) => {
      if (isReadyRef.current && webViewRef.current) {
        navigate(url);
        return;
      }
      pendingUrlRef.current = url;
    },
    [navigate, webViewRef],
  );

  const markReady = useCallback(() => {
    if (isReadyRef.current) return;
    isReadyRef.current = true;

    const pending = pendingUrlRef.current;
    if (!pending) return;

    pendingUrlRef.current = null;
    navigate(pending);
  }, [navigate]);

  return { enqueue, markReady };
};
```

- [ ] **Step 2: Create the public API**

Create `src/shared/lib/webview-entry/index.ts`:

```ts
export { useWebViewEntry } from './useWebViewEntry';
```

- [ ] **Step 3: Verify it type-checks**

Run: `npx tsc --noEmit`
Expected: no errors. (`App.tsx` still holds its own copy at this point; that is removed in Task 5.)

- [ ] **Step 4: Commit**

```bash
git add src/shared/lib/webview-entry
git commit -m "feat(webview-entry): add shared entry url queue" -- src/shared/lib/webview-entry
```

---

## Task 4: `useDeepLink`

**Files:**
- Create: `src/features/deep-link/lib/useDeepLink.ts`
- Create: `src/features/deep-link/index.ts`

- [ ] **Step 1: Write the hook**

Create `src/features/deep-link/lib/useDeepLink.ts`:

```ts
import { useEffect } from 'react';
import * as Linking from 'expo-linking';
import { resolveDeepLink } from '../model';

interface UseDeepLinkOptions {
  /** 검증을 통과한 URL만 전달된다. 안정된 참조여야 한다(useCallback 등). */
  onUrl: (url: string) => void;
}

/**
 * recipio:// 딥링크를 수신해 WebView 진입 URL로 넘긴다.
 *
 * social-auth도 'url' 리스너를 하나 갖고 있지만 auth/callback만 처리하고,
 * 이쪽은 resolveDeepLink가 /auth/callback을 막으므로 서로 겹치지 않는다.
 */
export const useDeepLink = ({ onUrl }: UseDeepLinkOptions) => {
  useEffect(() => {
    let isActive = true;

    const handle = (raw: string | null | undefined) => {
      if (!raw) return;
      const resolved = resolveDeepLink(raw);
      if (resolved) onUrl(resolved);
    };

    // 콜드 스타트: 앱이 꺼진 상태에서 딥링크로 켜지면 OS가 JS 로드보다 먼저
    // URL을 넘겨버리므로, 리스너만 달아두면 영영 받지 못한다.
    void Linking.getInitialURL().then((initialUrl) => {
      if (isActive) handle(initialUrl);
    });

    // 웜: 앱이 떠 있는 동안 도착하는 딥링크
    const subscription = Linking.addEventListener('url', ({ url }) => handle(url));

    return () => {
      isActive = false;
      subscription.remove();
    };
  }, [onUrl]);
};
```

- [ ] **Step 2: Create the slice public API**

Create `src/features/deep-link/index.ts`:

```ts
export { useDeepLink } from './lib/useDeepLink';
export { resolveDeepLink } from './model';
```

- [ ] **Step 3: Verify it type-checks**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add src/features/deep-link/lib src/features/deep-link/index.ts
git commit -m "feat(deep-link): handle cold start and warm deep links" -- src/features/deep-link/lib src/features/deep-link/index.ts
```

---

## Task 5: Wire into `App.tsx`

**Files:**
- Modify: `App.tsx`

- [ ] **Step 1: Add the imports**

In `App.tsx`, alongside the existing imports:

```ts
import { useWebViewEntry } from '@/shared/lib/webview-entry';
import { useDeepLink } from '@/features/deep-link';
```

- [ ] **Step 2: Replace the inline pending-URL logic**

Delete these lines from `AppContent` (currently `App.tsx:37-56`):

```ts
  // WebView 첫 로드 완료 여부. cold-start 공유는 WebView가 아직 준비 전이라
  // injectJavaScript가 소실되므로 준비되면 꺼내 쓸 수 있도록 ref에 대기시킨다.
  const isWebViewReadyRef = useRef(false);
  const pendingShareUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (!shareTargetUrl) return;

    if (isWebViewReadyRef.current && webViewRef.current) {
      // Warm share: 이미 떠 있는 WebView에 주입
      webViewRef.current.injectJavaScript(
        `window.location.href = ${JSON.stringify(shareTargetUrl)}; true;`
      );
    } else {
      // Cold start: 첫 로드 완료 시점에 주입하도록 대기
      pendingShareUrlRef.current = shareTargetUrl;
    }

    clearShareTarget();
  }, [shareTargetUrl, clearShareTarget]);
```

Replace with:

```ts
  const { enqueue, markReady } = useWebViewEntry({ webViewRef });

  useDeepLink({ onUrl: enqueue });

  useEffect(() => {
    if (!shareTargetUrl) return;
    enqueue(shareTargetUrl);
    clearShareTarget();
  }, [shareTargetUrl, clearShareTarget, enqueue]);
```

- [ ] **Step 3: Replace the flush in `handleWebViewLoadEnd`**

Delete these lines from `handleWebViewLoadEnd` (currently `App.tsx:73-82`):

```ts
    if (!isWebViewReadyRef.current) {
      isWebViewReadyRef.current = true;
      const pending = pendingShareUrlRef.current;
      if (pending) {
        pendingShareUrlRef.current = null;
        webViewRef.current?.injectJavaScript(
          `window.location.href = ${JSON.stringify(pending)}; true;`
        );
      }
    }
```

Replace with:

```ts
    markReady();
```

Also update the comment above `handleWebViewLoadEnd` from
`// WebView 로드 완료 시 알림 권한 상태 전송 + cold-start 공유 URL 대기분 처리` to
`// WebView 로드 완료 시 진입 URL 대기분 처리 + 알림 권한 상태 전송`.

- [ ] **Step 4: Verify it type-checks**

Run: `npx tsc --noEmit`
Expected: no errors. If `useRef` is now unused, remove it from the `react` import — `webViewRef` still uses it, so it should remain.

- [ ] **Step 5: Run lint**

Run: `npx eslint App.tsx src/features/deep-link src/shared/lib/webview-entry`
Expected: no errors.

- [ ] **Step 6: Run the full test suite**

Run: `npm test`
Expected: PASS, 22 tests.

- [ ] **Step 7: Commit**

```bash
git add App.tsx
git commit -m "feat(app): route deep links through shared webview entry queue" -- App.tsx
```

---

## Task 6: Manual verification

Requires a dev client build (`npx expo run:ios` / `run:android`, or the existing internal build) — the `recipio` scheme is already registered in the shipped app, so no rebuild is needed for the scheme itself, but the JS changes must be loaded.

- [ ] **Step 1: Warm deep link**

With the app open on the home screen:

```bash
npx uri-scheme open "recipio://events/world-recipes" --ios
```

Expected: the WebView navigates to the world-recipes event page.

- [ ] **Step 2: Cold-start deep link**

Force-quit the app, then run the same command.

Expected: the app launches and lands on the event page, not home. This is the path that was completely broken before (`getInitialURL` was never called).

- [ ] **Step 3: Blocked path**

```bash
npx uri-scheme open "recipio://api/auth/app-callback?code=test" --ios
```

Expected: the app opens on home from cold start, or stays on the current page if already open. It must NOT navigate to the callback URL.

- [ ] **Step 4: Repeat steps 1-3 on Android**

```bash
npx uri-scheme open "recipio://events/world-recipes" --android
```

- [ ] **Step 5: Share-intent regression**

Share a YouTube link to the app from cold start and from warm start. Both must still land on `/recipes/new/youtube?url=…`. This exercises the queue that was refactored.

- [ ] **Step 6: Social login regression**

Log in with Google on both platforms. The `social-auth` `url` listener and the new `deep-link` listener now coexist; confirm the callback still completes and `resolveDeepLink` does not swallow it.

- [ ] **Step 7: iOS share extension regression**

Share a link to the app on iOS specifically. The extension wakes the app with `recipio://dataUrl=…`, which both listeners now see. Confirm the share still works and the app does not navigate to a `dataUrl=` page.

---

## After implementation

Ship in the next build (no `expo-updates`, so JS changes need a build). Then set the App Store Connect in-app event deep link to `recipio://events/world-recipes` and verify by pasting the URL into Notes and tapping it.

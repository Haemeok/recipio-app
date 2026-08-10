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

const isBlockedPath = (pathname: string): boolean => {
  // 백엔드가 대소문자를 어떻게 라우팅하든 이쪽에서 닫는다.
  // 소문자화는 비교용일 뿐, 반환 URL의 경로 대소문자는 보존된다.
  const lowered = pathname.toLowerCase();
  return BLOCKED_PREFIXES.some(
    (prefix) => lowered === prefix || lowered.startsWith(`${prefix}/`),
  );
};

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

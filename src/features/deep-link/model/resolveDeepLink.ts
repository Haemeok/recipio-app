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

/**
 * 차단 접두사 비교용 경로를 만든다.
 *
 * 서버가 //api → /api 로 308 리다이렉트하고, new URL은 경로의 퍼센트
 * 인코딩을 디코드하지 않는다. 둘 다 접기 전에 비교하면 차단이 무의미해진다.
 * 여기서 만든 값은 비교에만 쓰고, 반환 URL의 경로는 원본 그대로 둔다.
 */
const toMatchablePath = (pathname: string): string | null => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // 깨진 퍼센트 인코딩 — 무엇인지 판단할 수 없으면 거부한다.
    return null;
  }
  return decoded.replace(/\/{2,}/g, '/').toLowerCase();
};

const isBlockedPath = (matchablePath: string): boolean =>
  BLOCKED_PREFIXES.some(
    (prefix) => matchablePath === prefix || matchablePath.startsWith(`${prefix}/`),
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

  // userinfo와 포트는 의도한 표면이 아니다. https://evil.com@recipio.kr/ 같은
  // 형태가 통과하면 출력 URL에 그대로 남는다.
  if (url.username || url.password || url.port) return null;

  // includes()가 아니라 정확 비교여야 한다. includes였다면
  // https://recipio.kr.evil.com 이 통과해 앱 안에서 피싱 페이지가 열린다.
  // RN의 URL 폴리필은 Node와 달리 hostname을 소문자화하지 않을 수 있어
  // 여기서 직접 낮춘다.
  const hostname = url.hostname.toLowerCase();
  if (hostname !== ALLOWED_HOSTNAME && hostname !== `www.${ALLOWED_HOSTNAME}`) {
    return null;
  }

  const matchablePath = toMatchablePath(url.pathname);
  if (matchablePath === null) return null;
  if (isBlockedPath(matchablePath)) return null;

  // hostname과 달리 경로·쿼리는 대소문자가 보존되므로 낮춰서 비교한다.
  // pathname만 보면 ?dataUrl=... 형태를 놓치므로 href 전체를 본다.
  if (url.href.toLowerCase().includes(SHARE_EXTENSION_MARKER)) return null;

  return url.toString();
};

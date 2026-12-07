const PROD_WEBVIEW_BASE_URL = 'https://recipio.kr';

const isPrivateIPv4 = (hostname: string): boolean => {
  const parts = hostname.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) {
    return false;
  }
  const [first, second] = parts.map(Number);
  return first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
};

const resolveWebViewBaseUrl = (): string => {
  if (!__DEV__) return PROD_WEBVIEW_BASE_URL;
  const raw = process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL?.trim();
  if (!raw) return PROD_WEBVIEW_BASE_URL;
  try {
    const parsed = new URL(raw);
    const isLocalHttp = parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' ||
        isPrivateIPv4(parsed.hostname));
    const isDevelopmentServer =
      !parsed.username && !parsed.password &&
      (parsed.protocol === 'https:' || isLocalHttp);
    if (isDevelopmentServer) {
      return parsed.origin;
    }
    console.warn('[webview] EXPO_PUBLIC_DEV_WEBVIEW_URL ignored (HTTPS or local/private IPv4 HTTP required)');
  } catch {
    console.warn('[webview] EXPO_PUBLIC_DEV_WEBVIEW_URL invalid URL:', raw);
  }
  return PROD_WEBVIEW_BASE_URL;
};

export const WEBVIEW_BASE_URL = resolveWebViewBaseUrl();

export const WEBVIEW_PATHS = {
  HOME: '/',
  YOUTUBE_IMPORT: '/recipes/new/youtube',
  APP_CALLBACK: '/api/auth/app-callback',
} as const;

export const buildShareTargetUrl = (sharedUrl: string): string => {
  const url = new URL(WEBVIEW_PATHS.YOUTUBE_IMPORT, WEBVIEW_BASE_URL);
  url.searchParams.set('url', sharedUrl);
  return url.toString();
};

export const buildAppCallbackUrl = (code: string, diagId: string): string => {
  const url = new URL(WEBVIEW_PATHS.APP_CALLBACK, WEBVIEW_BASE_URL);
  url.searchParams.set('code', code);
  url.searchParams.set('diagId', diagId);
  return url.toString();
};

if (__DEV__) {
  try {
    const sample = buildAppCallbackUrl('test-code', 'test-diag');
    const parsed = new URL(sample);
    if (!parsed.pathname.endsWith('/api/auth/app-callback')) {
      console.warn(
        '[webview] buildAppCallbackUrl pathname 비정상:',
        parsed.pathname,
        '(expected to end with /api/auth/app-callback)'
      );
    }
  } catch (e) {
    console.warn('[webview] buildAppCallbackUrl 파싱 실패:', e);
  }
}

// 외부 OAuth 페이지 (네이티브 floating back bar 표시 대상)
// 네이버는 자체 뒤로가기 있으므로 제외.
export const EXTERNAL_AUTH_DOMAINS = ['accounts.kakao.com'] as const;

export const isExternalAuthPage = (url: string): boolean =>
  EXTERNAL_AUTH_DOMAINS.some((domain) => url.includes(domain));

// 내부 도메인 (WebView에서 그대로 로드)
export const INTERNAL_DOMAINS: readonly string[] =
  ['capstone-frontend', 'vercel.app', 'recipio.kr'];

export const isDevelopmentWebViewUrl = (url: string): boolean => {
  if (!__DEV__ || WEBVIEW_BASE_URL === PROD_WEBVIEW_BASE_URL) return false;
  try {
    const parsed = new URL(url);
    return !parsed.username && !parsed.password &&
      parsed.origin === new URL(WEBVIEW_BASE_URL).origin;
  } catch {
    return false;
  }
};

// OAuth 로그인 과정 도메인 (WebView 안에서 처리)
export const OAUTH_DOMAINS = [
  'accounts.kakao.com',
  'kauth.kakao.com',
  'nid.naver.com',
  'accounts.google.com',
  'appleid.apple.com',
] as const;

// 임베딩 허용 도메인 (유튜브 등)
export const ALLOWED_EMBED_DOMAINS = [
  'youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'googlevideo.com',
  'ytimg.com',
] as const;

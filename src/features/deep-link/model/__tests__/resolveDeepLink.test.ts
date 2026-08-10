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

    it('경로의 대소문자를 보존한다', () => {
      expect(resolveDeepLink('recipio://events/World-Recipes')).toBe(
        'https://recipio.kr/events/World-Recipes'
      );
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

    it('userinfo가 붙은 URL을 거부한다', () => {
      expect(resolveDeepLink('https://evil.com@recipio.kr/x')).toBeNull();
    });

    it('포트가 붙은 URL을 거부한다', () => {
      expect(resolveDeepLink('https://recipio.kr:8443/x')).toBeNull();
    });

    it('www 서브도메인을 허용한다', () => {
      expect(resolveDeepLink('https://www.recipio.kr/events/world-recipes')).toBe(
        'https://www.recipio.kr/events/world-recipes'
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
      'recipio://API/auth/app-callback?code=attacker',
      'recipio://OAuth2/authorization/kakao',
      'recipio:///api/auth/app-callback?code=x',
      'recipio:////api/auth/app-callback?code=x',
      'recipio://\\api/auth/app-callback?code=x',
      'recipio://x/..//api/auth/app-callback?code=x',
      'https://recipio.kr//api/auth/app-callback?code=x',
      'recipio://%61pi/auth/app-callback?code=x',
      'recipio://api%2fauth/app-callback?code=x',
      'recipio://x/../api/auth/app-callback?code=x',
      'recipio://x/%2e%2e/api/auth/app-callback?code=x',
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

    it('쿼리 형태의 dataUrl도 거부한다', () => {
      expect(resolveDeepLink('recipio://?dataUrl=abc#text')).toBeNull();
    });
  });

  describe('잘못된 입력', () => {
    it.each(['', 'not a url', 'ftp://recipio.kr/x'])('%s 를 거부한다', (url) => {
      expect(resolveDeepLink(url)).toBeNull();
    });
  });

  describe('정상 경로 회귀 방지', () => {
    it('한글 경로를 막지 않는다', () => {
      const result = resolveDeepLink('recipio://recipes/김치찌개');
      expect(result).toBe('https://recipio.kr/recipes/%EA%B9%80%EC%B9%98%EC%B0%8C%EA%B0%9C');
    });

    it('접두사와 앞부분만 겹치는 경로를 막지 않는다', () => {
      expect(resolveDeepLink('recipio://apiary')).toBe('https://recipio.kr/apiary');
      expect(resolveDeepLink('recipio://logins')).toBe('https://recipio.kr/logins');
    });
  });
});

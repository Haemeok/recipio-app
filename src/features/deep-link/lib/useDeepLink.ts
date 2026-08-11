import { useEffect, useRef } from 'react';
import * as Linking from 'expo-linking';
import { resolveDeepLink } from '../model';

interface UseDeepLinkOptions {
  /** 검증을 통과한 URL만 전달된다. */
  onUrl: (url: string) => void;
}

/**
 * recipio:// 딥링크를 수신해 WebView 진입 URL로 넘긴다.
 *
 * social-auth도 'url' 리스너를 하나 갖고 있지만 auth/callback만 처리하고,
 * 이쪽은 resolveDeepLink의 허용 목록이 /auth/callback을 통과시키지 않으므로
 * 서로 겹치지 않는다.
 */
export const useDeepLink = ({ onUrl }: UseDeepLinkOptions) => {
  // onUrl이 매 렌더 새 함수여도 재구독되지 않도록 최신 참조만 들고 간다.
  // 재구독되면 getInitialURL이 다시 불려 콜드 스타트 URL이 반복 주입된다.
  const onUrlRef = useRef(onUrl);
  onUrlRef.current = onUrl;

  useEffect(() => {
    let isActive = true;

    const handle = (raw: string | null | undefined) => {
      if (!raw) return;
      const resolved = resolveDeepLink(raw);
      if (resolved) onUrlRef.current(resolved);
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
  }, []);
};

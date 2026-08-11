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

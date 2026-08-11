import { useCallback, useRef, type RefObject } from 'react';
import type { WebView } from 'react-native-webview';

import { createEntryQueue, type EntryQueue } from './createEntryQueue';

interface UseWebViewEntryOptions {
  webViewRef: RefObject<WebView | null>;
}

/**
 * WebView 진입 URL 큐. 공유 인텐트와 딥링크가 함께 쓴다.
 *
 * 대기·준비 판단은 createEntryQueue가 하고, 여기서는 실제 주입만 담당한다.
 * 반환하는 enqueue/markReady는 참조가 고정이므로 effect deps에 넣어도 안전하다.
 */
export const useWebViewEntry = ({ webViewRef }: UseWebViewEntryOptions) => {
  const queueRef = useRef<EntryQueue | null>(null);

  if (queueRef.current === null) {
    queueRef.current = createEntryQueue({
      navigate: (url) => {
        const webView = webViewRef.current;
        if (!webView) return false;

        webView.injectJavaScript(
          `window.location.href = ${JSON.stringify(url)}; true;`,
        );
        return true;
      },
    });
  }

  const queue = queueRef.current;

  const enqueue = useCallback((url: string) => queue.enqueue(url), [queue]);
  const markReady = useCallback(() => queue.markReady(), [queue]);

  return { enqueue, markReady };
};

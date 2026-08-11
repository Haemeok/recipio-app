interface CreateEntryQueueDeps {
  /** WebView로 이동시켰으면 true, 보낼 WebView가 없으면 false */
  navigate: (url: string) => boolean;
}

export interface EntryQueue {
  enqueue: (url: string) => void;
  markReady: () => void;
}

/**
 * WebView 진입 URL 큐의 상태 기계.
 *
 * 콜드 스타트(공유·딥링크로 앱이 켜지는 경우)에는 WebView가 아직 준비 전이라
 * 주입이 소실된다. 그래서 보낼 수 없는 URL은 대기시켰다가 다음 준비 시점에 보낸다.
 *
 * 대기 슬롯은 하나이고 나중에 들어온 URL이 이긴다. 공유와 딥링크가 동시에
 * 콜드 스타트를 일으킬 수는 없고, 대기 중에 새 의도가 들어왔다면 그쪽이 정답이다.
 *
 * markReady는 매 로드 완료마다 불린다. 일회성이 아닌 이유는, 오프라인 화면 전환
 * 등으로 WebView가 언마운트됐다 돌아오는 경우에도 대기분을 꺼내야 하기 때문이다.
 * 보내지 못하면 대기를 유지한다 — onLoadEnd는 로드 실패 시에도 불리므로,
 * 소비부터 하면 URL만 사라진다.
 */
export const createEntryQueue = ({ navigate }: CreateEntryQueueDeps): EntryQueue => {
  let isReady = false;
  let pendingUrl: string | null = null;

  return {
    enqueue(url) {
      if (isReady && navigate(url)) return;
      pendingUrl = url;
    },

    markReady() {
      isReady = true;

      if (pendingUrl === null) return;
      if (!navigate(pendingUrl)) return;

      pendingUrl = null;
    },
  };
};

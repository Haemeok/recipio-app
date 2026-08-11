import { createEntryQueue } from '../createEntryQueue';

const setup = () => {
  const navigated: string[] = [];
  let hasWebView = true;

  const queue = createEntryQueue({
    navigate: (url) => {
      if (!hasWebView) return false;
      navigated.push(url);
      return true;
    },
  });

  return {
    queue,
    navigated,
    detachWebView: () => {
      hasWebView = false;
    },
    attachWebView: () => {
      hasWebView = true;
    },
  };
};

describe('createEntryQueue', () => {
  it('준비 전에 들어온 URL은 준비 시점에 주입한다', () => {
    const { queue, navigated } = setup();

    queue.enqueue('https://recipio.kr/events/a');
    expect(navigated).toEqual([]);

    queue.markReady();
    expect(navigated).toEqual(['https://recipio.kr/events/a']);
  });

  it('준비 후에 들어온 URL은 즉시 주입한다', () => {
    const { queue, navigated } = setup();

    queue.markReady();
    queue.enqueue('https://recipio.kr/events/a');

    expect(navigated).toEqual(['https://recipio.kr/events/a']);
  });

  it('대기 중에 새 URL이 오면 나중 것이 이긴다', () => {
    const { queue, navigated } = setup();

    queue.enqueue('https://recipio.kr/events/a');
    queue.enqueue('https://recipio.kr/events/b');
    queue.markReady();

    expect(navigated).toEqual(['https://recipio.kr/events/b']);
  });

  it('한 번 주입한 URL을 다음 로드에서 다시 주입하지 않는다', () => {
    const { queue, navigated } = setup();

    queue.enqueue('https://recipio.kr/events/a');
    queue.markReady();
    queue.markReady();
    queue.markReady();

    expect(navigated).toEqual(['https://recipio.kr/events/a']);
  });

  it('대기분이 없으면 준비 시점에 아무것도 하지 않는다', () => {
    const { queue, navigated } = setup();

    queue.markReady();

    expect(navigated).toEqual([]);
  });

  // 회귀 방지: 오프라인 화면 전환으로 WebView가 사라졌다 돌아오는 경우.
  // markReady가 일회성이면 여기서 URL이 영영 유실된다.
  it('준비 이후 WebView가 사라졌다 돌아와도 대기분을 주입한다', () => {
    const { queue, navigated, detachWebView, attachWebView } = setup();

    queue.markReady();
    detachWebView();

    queue.enqueue('https://recipio.kr/events/a');
    expect(navigated).toEqual([]);

    attachWebView();
    queue.markReady();

    expect(navigated).toEqual(['https://recipio.kr/events/a']);
  });

  // 회귀 방지: onLoadEnd는 로드 실패 시에도 불린다.
  // 소비부터 하면 보내지도 못한 채 URL이 사라진다.
  it('주입에 실패하면 대기분을 버리지 않는다', () => {
    const { queue, navigated, detachWebView, attachWebView } = setup();

    queue.enqueue('https://recipio.kr/events/a');
    detachWebView();
    queue.markReady();
    expect(navigated).toEqual([]);

    attachWebView();
    queue.markReady();
    expect(navigated).toEqual(['https://recipio.kr/events/a']);
  });
});

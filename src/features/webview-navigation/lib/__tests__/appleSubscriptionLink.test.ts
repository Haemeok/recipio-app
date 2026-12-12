import { Linking, Platform } from "react-native";
import type { ShouldStartLoadRequest } from "react-native-webview/lib/WebViewTypes";
import { createNavigationGate } from "../createNavigationGate";

const mockOpenBrowser = jest.fn();

jest.mock("expo-web-browser", () => ({
  openBrowserAsync: (...args: unknown[]) => mockOpenBrowser(...args),
}));
jest.mock("@/features/social-auth", () => ({ isSocialLoginUrl: () => false }));

beforeEach(() => {
  jest.resetAllMocks();
});

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
};

test.each([
  "https://apps.apple.com/account/subscriptions",
  "https://apps.apple.com/account/subscriptions?itscg=30200",
  "https://apps.apple.com/account/subscriptions/manage",
  "https://reportaproblem.apple.com/",
  "https://reportaproblem.apple.com/?s=6",
])("T-21: iOS에서 App Store 구독 관리·환불 링크(%s)를 Linking.openURL로 연다", (targetUrl) => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  const openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  const gate = createNavigationGate({ handleSocialLogin: jest.fn() });

  const result = gate({
    url: targetUrl,
    navigationType: "click",
    isTopFrame: true,
  } as ShouldStartLoadRequest);

  expect(result).toBe(false);
  expect(openUrlSpy).toHaveBeenCalledWith(targetUrl);
  expect(mockOpenBrowser).not.toHaveBeenCalled();

  openUrlSpy.mockRestore();
});

test.each([
  "https://apps.apple.com.evil.example/account/subscriptions",
  "https://reportaproblem.apple.com.evil.example/",
  "https://apps.apple.com/account/subscriptions-evil",
  "https://apps.apple.com/kr/app/recipio/id123456789",
  "http://apps.apple.com/account/subscriptions",
])("T-21: iOS에서 위장 호스트나 허용 외 경로(%s)는 Linking.openURL로 열지 않는다", (targetUrl) => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  const openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  const gate = createNavigationGate({ handleSocialLogin: jest.fn() });

  const result = gate({
    url: targetUrl,
    navigationType: "click",
    isTopFrame: true,
  } as ShouldStartLoadRequest);

  expect(result).toBe(false);
  expect(openUrlSpy).not.toHaveBeenCalled();
  expect(mockOpenBrowser).toHaveBeenCalledWith(targetUrl);

  openUrlSpy.mockRestore();
});

test.each([
  "https://apps.apple.com/account/subscriptions",
  "https://apps.apple.com/account/subscriptions?itscg=30200",
  "https://apps.apple.com/account/subscriptions/manage",
])(
  "T-22: iOS에서 App Store 구독 관리 링크(%s)는 StoreKit 인앱 시트 콜백을 우선 호출하고 성공 시 Linking.openURL을 호출하지 않는다",
  async (targetUrl) => {
    Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
    const openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    const onOpenManageSubscriptions = jest.fn().mockResolvedValue(true);
    const gate = createNavigationGate({
      handleSocialLogin: jest.fn(),
      onOpenManageSubscriptions,
    });

    const result = gate({
      url: targetUrl,
      navigationType: "click",
      isTopFrame: true,
    } as ShouldStartLoadRequest);
    await flushMicrotasks();

    expect(result).toBe(false);
    expect(onOpenManageSubscriptions).toHaveBeenCalledTimes(1);
    expect(openUrlSpy).not.toHaveBeenCalled();
    expect(mockOpenBrowser).not.toHaveBeenCalled();

    openUrlSpy.mockRestore();
  }
);

test("T-22: iOS 구독 관리 인앱 시트가 false를 반환하거나 실패하면 Linking.openURL로 안전하게 폴백한다", async () => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  const openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  const targetUrl = "https://apps.apple.com/account/subscriptions";

  const falseHandler = jest.fn().mockResolvedValue(false);
  const falseGate = createNavigationGate({
    handleSocialLogin: jest.fn(),
    onOpenManageSubscriptions: falseHandler,
  });
  expect(
    falseGate({
      url: targetUrl,
      navigationType: "click",
      isTopFrame: true,
    } as ShouldStartLoadRequest)
  ).toBe(false);
  await flushMicrotasks();
  expect(falseHandler).toHaveBeenCalledTimes(1);
  expect(openUrlSpy).toHaveBeenCalledWith(targetUrl);

  openUrlSpy.mockClear();
  const rejectHandler = jest.fn().mockRejectedValue(new Error("sheet failed"));
  const rejectGate = createNavigationGate({
    handleSocialLogin: jest.fn(),
    onOpenManageSubscriptions: rejectHandler,
  });
  expect(
    rejectGate({
      url: targetUrl,
      navigationType: "click",
      isTopFrame: true,
    } as ShouldStartLoadRequest)
  ).toBe(false);
  await flushMicrotasks();
  expect(rejectHandler).toHaveBeenCalledTimes(1);
  expect(openUrlSpy).toHaveBeenCalledWith(targetUrl);

  openUrlSpy.mockRestore();
});

test.each([
  "https://reportaproblem.apple.com/",
  "https://reportaproblem.apple.com/?s=6",
])(
  "T-22: iOS에서 Apple 환불 링크(%s)는 구독 관리 인앱 시트를 호출하지 않고 Linking.openURL로 연다",
  async (targetUrl) => {
    Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
    const openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    const onOpenManageSubscriptions = jest.fn().mockResolvedValue(true);
    const gate = createNavigationGate({
      handleSocialLogin: jest.fn(),
      onOpenManageSubscriptions,
    });

    const result = gate({
      url: targetUrl,
      navigationType: "click",
      isTopFrame: true,
    } as ShouldStartLoadRequest);
    await flushMicrotasks();

    expect(result).toBe(false);
    expect(onOpenManageSubscriptions).not.toHaveBeenCalled();
    expect(openUrlSpy).toHaveBeenCalledWith(targetUrl);
    expect(mockOpenBrowser).not.toHaveBeenCalled();

    openUrlSpy.mockRestore();
  }
);

test("T-21: Android에서는 App Store 구독 관리 링크를 Linking.openURL로 가로채지 않는다", () => {
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  const openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  const gate = createNavigationGate({ handleSocialLogin: jest.fn() });
  const targetUrl = "https://apps.apple.com/account/subscriptions";

  const result = gate({
    url: targetUrl,
    navigationType: "click",
    isTopFrame: true,
  } as ShouldStartLoadRequest);

  expect(result).toBe(false);
  expect(openUrlSpy).not.toHaveBeenCalled();
  expect(mockOpenBrowser).toHaveBeenCalledWith(targetUrl);

  openUrlSpy.mockRestore();
});

test.each([
  "https://apps.apple.com/account/subscriptions",
  "https://apps.apple.com/account/subscriptions?itscg=30200",
  "https://apps.apple.com/account/subscriptions/manage",
])(
  "T-22: iOS에서 App Store 구독 관리 링크(%s)는 StoreKit 인앱 시트 콜백을 우선 호출하고 성공 시 Linking.openURL을 호출하지 않는다",
  async (targetUrl) => {
    Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
    const openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    const onOpenManageSubscriptions = jest.fn().mockResolvedValue(true);
    const gate = createNavigationGate({
      handleSocialLogin: jest.fn(),
      onOpenManageSubscriptions,
    });

    const result = gate({
      url: targetUrl,
      navigationType: "click",
      isTopFrame: true,
    } as ShouldStartLoadRequest);
    await flushMicrotasks();

    expect(result).toBe(false);
    expect(onOpenManageSubscriptions).toHaveBeenCalledTimes(1);
    expect(openUrlSpy).not.toHaveBeenCalled();
    expect(mockOpenBrowser).not.toHaveBeenCalled();

    openUrlSpy.mockRestore();
  }
);

test("T-22: iOS 구독 관리 인앱 시트가 false를 반환하거나 실패하면 Linking.openURL로 안전하게 폴백한다", async () => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  const openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  const targetUrl = "https://apps.apple.com/account/subscriptions";

  const falseHandler = jest.fn().mockResolvedValue(false);
  const falseGate = createNavigationGate({
    handleSocialLogin: jest.fn(),
    onOpenManageSubscriptions: falseHandler,
  });
  expect(
    falseGate({
      url: targetUrl,
      navigationType: "click",
      isTopFrame: true,
    } as ShouldStartLoadRequest)
  ).toBe(false);
  await flushMicrotasks();
  expect(falseHandler).toHaveBeenCalledTimes(1);
  expect(openUrlSpy).toHaveBeenCalledWith(targetUrl);

  openUrlSpy.mockClear();
  const rejectHandler = jest.fn().mockRejectedValue(new Error("sheet failed"));
  const rejectGate = createNavigationGate({
    handleSocialLogin: jest.fn(),
    onOpenManageSubscriptions: rejectHandler,
  });
  expect(
    rejectGate({
      url: targetUrl,
      navigationType: "click",
      isTopFrame: true,
    } as ShouldStartLoadRequest)
  ).toBe(false);
  await flushMicrotasks();
  expect(rejectHandler).toHaveBeenCalledTimes(1);
  expect(openUrlSpy).toHaveBeenCalledWith(targetUrl);

  openUrlSpy.mockRestore();
});

test.each([
  "https://reportaproblem.apple.com/",
  "https://reportaproblem.apple.com/?s=6",
])(
  "T-22: iOS에서 Apple 환불 링크(%s)는 구독 관리 인앱 시트를 호출하지 않고 Linking.openURL로 연다",
  async (targetUrl) => {
    Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
    const openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    const onOpenManageSubscriptions = jest.fn().mockResolvedValue(true);
    const gate = createNavigationGate({
      handleSocialLogin: jest.fn(),
      onOpenManageSubscriptions,
    });

    const result = gate({
      url: targetUrl,
      navigationType: "click",
      isTopFrame: true,
    } as ShouldStartLoadRequest);
    await flushMicrotasks();

    expect(result).toBe(false);
    expect(onOpenManageSubscriptions).not.toHaveBeenCalled();
    expect(openUrlSpy).toHaveBeenCalledWith(targetUrl);
    expect(mockOpenBrowser).not.toHaveBeenCalled();

    openUrlSpy.mockRestore();
  }
);

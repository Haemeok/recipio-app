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

test("T-app-11: opens Google Play subscription management URL via Linking on Android", () => {
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  const openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);

  const gate = createNavigationGate({ handleSocialLogin: jest.fn() });
  const manageUrl =
    "https://play.google.com/store/account/subscriptions?sku=plus_monthly&package=kr.recipio.app";

  const result = gate({
    url: manageUrl,
    navigationType: "click",
    isTopFrame: true,
  } as ShouldStartLoadRequest);

  expect(result).toBe(false);
  expect(openUrlSpy).toHaveBeenCalledWith(manageUrl);
  expect(mockOpenBrowser).not.toHaveBeenCalled();

  openUrlSpy.mockRestore();
});

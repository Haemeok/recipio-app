import React from "react";
import { Platform } from "react-native";
import TestRenderer, { act } from "react-test-renderer";
import type { WebView } from "react-native-webview";
import { useBridge } from "@/features/bridge/lib/useBridge";
import { storeSubscriptionQuoteHandler } from "../storeSubscriptionQuoteHandler";

const mockFetchProducts = jest.fn();
const mockInitConnection = jest.fn();

jest.mock("expo-iap", () => ({
  initConnection: () => mockInitConnection(),
  fetchProducts: (input: unknown) => mockFetchProducts(input),
}));

jest.mock("react-native", () => ({ Platform: { OS: "android" } }));

jest.mock("@/features/bridge/model", () => ({
  messageRouter: {
    parse: jest.fn(),
    route: jest.fn(),
  },
}));

const sendToWebView = jest.fn();
const context = {
  sourceUrl: "https://www.recipio.kr/my",
  webViewRef: { current: null },
  captureTargetRef: { current: null },
  sendToWebView,
};

const request = {
  v: 1,
  requestId: "quote-1",
  productId: "test.monthly",
  platform: "android",
  basePlanId: "monthly",
};

const originalDev = __DEV__;
const originalDevWebViewUrl = process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL;

const requestQuote = (payload: unknown, sourceUrl = context.sourceUrl) =>
  storeSubscriptionQuoteHandler.handle(
    { type: "STORE_SUBSCRIPTION_QUOTE_REQUEST", payload },
    { ...context, sourceUrl }
  );

beforeEach(() => {
  jest.resetAllMocks();
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  mockInitConnection.mockResolvedValue(true);
});

afterEach(() => {
  Object.defineProperty(globalThis, "__DEV__", { value: originalDev, configurable: true });
  if (originalDevWebViewUrl === undefined) {
    delete process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL;
  } else {
    process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL = originalDevWebViewUrl;
  }
});

test("blocks quote requests on non-Android platforms with unavailable status", async () => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });

  await requestQuote({
    v: 1,
    requestId: request.requestId,
    productId: request.productId,
    platform: "ios",
  });

  expect(mockInitConnection).not.toHaveBeenCalled();
  expect(mockFetchProducts).not.toHaveBeenCalled();
  expect(sendToWebView).toHaveBeenCalledWith("STORE_SUBSCRIPTION_QUOTE_RESULT", {
    v: 1,
    requestId: request.requestId,
    status: "unavailable",
  });
});

test("returns the recurring price for the requested Android base plan", async () => {
  mockFetchProducts.mockResolvedValue([
    {
      id: request.productId,
      platform: "android",
      displayPrice: "$0.00",
      subscriptionOffers: [
        {
          basePlanIdAndroid: "yearly",
          pricingPhasesAndroid: {
            pricingPhaseList: [{ recurrenceMode: 1, formattedPrice: "$99.00" }],
          },
        },
        {
          basePlanIdAndroid: "monthly",
          pricingPhasesAndroid: {
            pricingPhaseList: [
              { recurrenceMode: 2, formattedPrice: "$0.00" },
              { recurrenceMode: 1, formattedPrice: "$10.00" },
            ],
          },
        },
      ],
    },
  ]);

  await requestQuote(request, "https://recipio.kr/my");

  expect(mockFetchProducts).toHaveBeenCalledWith({ skus: [request.productId], type: "subs" });
  expect(sendToWebView).toHaveBeenCalledWith("STORE_SUBSCRIPTION_QUOTE_RESULT", {
    v: 1,
    requestId: request.requestId,
    status: "available",
    displayPrice: "$10.00",
  });
});

test("does not contact the store for an external origin or missing Android base plan", async () => {
  await requestQuote(request, "https://recipio.kr.example.com/my");
  await requestQuote({ v: 1, requestId: "quote-2", productId: "test.monthly", platform: "android" });

  expect(mockInitConnection).not.toHaveBeenCalled();
  expect(sendToWebView).not.toHaveBeenCalled();
});

test("returns a failure without a price when the store rejects the query", async () => {
  mockFetchProducts.mockRejectedValue(new Error("store failure"));

  await requestQuote(request);

  expect(sendToWebView).toHaveBeenCalledWith("STORE_SUBSCRIPTION_QUOTE_RESULT", {
    v: 1,
    requestId: request.requestId,
    status: "failed",
  });
});

test.each([
  ["https://www.recipio.kr", ["https://www.recipio.kr"]],
  ["http://localhost:3000", ["http://localhost:3000"]],
  ["https://192.168.0.10:8443", ["https://192.168.0.10:8443"]],
])("does not prepend www. for base URL %s in getTrustedBillingOrigins", (baseUrl, expected) => {
  Object.defineProperty(globalThis, "__DEV__", { value: true, configurable: true });
  process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL = baseUrl;

  let origins: string[] = [];
  jest.isolateModules(() => {
    const mod =
      require("@/features/billing/model/trustedOrigin") as typeof import("@/features/billing/model/trustedOrigin");
    origins = mod.getTrustedBillingOrigins();
  });

  expect(origins).toEqual(expected);
});

test("guards STORE_SUBSCRIPTION_QUOTE_RESULT delivery with window.location.origin check in useBridge", async () => {
  const injectJavaScript = jest.fn();
  const webViewRef = { current: { injectJavaScript } as unknown as WebView };
  const captureTargetRef = { current: null };
  let capturedSend!: ReturnType<typeof useBridge>["sendToWebView"];

  const Harness = () => {
    capturedSend = useBridge({ webViewRef, captureTargetRef }).sendToWebView;
    return null;
  };

  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(Harness));
  });

  capturedSend("STORE_SUBSCRIPTION_QUOTE_RESULT", {
    v: 1,
    requestId: "quote-1",
    status: "available",
    displayPrice: "₩2,900",
  });

  expect(injectJavaScript).toHaveBeenCalledTimes(1);
  const injectedScript = injectJavaScript.mock.calls[0][0] as string;
  expect(injectedScript).toContain("allowed.indexOf(window.location.origin) !== -1");
  expect(injectedScript).toContain("STORE_SUBSCRIPTION_QUOTE_RESULT");

  await act(async () => {
    tree.unmount();
  });
});

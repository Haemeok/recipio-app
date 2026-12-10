import { Platform } from "react-native";
import { storeSubscriptionQuoteHandler } from "../storeSubscriptionQuoteHandler";

const mockFetchProducts = jest.fn();
const mockInitConnection = jest.fn();

jest.mock("expo-iap", () => ({
  initConnection: () => mockInitConnection(),
  fetchProducts: (input: unknown) => mockFetchProducts(input),
}));

jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));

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
  platform: "ios",
};

const requestQuote = (payload: unknown, sourceUrl = context.sourceUrl) =>
  storeSubscriptionQuoteHandler.handle(
    { type: "STORE_SUBSCRIPTION_QUOTE_REQUEST", payload },
    { ...context, sourceUrl }
  );

beforeEach(() => {
  jest.resetAllMocks();
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  mockInitConnection.mockResolvedValue(true);
});

test("returns the matching iOS subscription's store price", async () => {
  mockFetchProducts.mockResolvedValue([
    { id: request.productId, platform: "ios", displayPrice: "$10.00" },
  ]);

  await requestQuote(request);

  expect(mockFetchProducts).toHaveBeenCalledWith({ skus: [request.productId], type: "subs" });
  expect(sendToWebView).toHaveBeenCalledWith("STORE_SUBSCRIPTION_QUOTE_RESULT", {
    v: 1,
    requestId: request.requestId,
    status: "available",
    displayPrice: "$10.00",
  });
});

test("returns the recurring price for the requested Android base plan", async () => {
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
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

  await requestQuote({ ...request, platform: "android", basePlanId: "monthly" });

  expect(sendToWebView).toHaveBeenCalledWith("STORE_SUBSCRIPTION_QUOTE_RESULT", {
    v: 1,
    requestId: request.requestId,
    status: "available",
    displayPrice: "$10.00",
  });
});

test("does not contact the store for an external origin or missing Android base plan", async () => {
  await requestQuote(request, "https://recipio.kr.example.com/my");
  await requestQuote({ ...request, platform: "android" });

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

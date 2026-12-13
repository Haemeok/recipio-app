import { AppState, Platform, type AppStateStatus } from "react-native";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import {
  authStateHandler,
  resetAuthStateHandlerForTests,
} from "@/features/bridge/model/handlers/authStateHandler";
import { billingHandler } from "@/features/bridge/model/handlers/billingHandler";
import { androidBillingService, useAndroidBillingLifecycle } from "@/features/billing";

const mockCookieClear = jest.fn();
const mockCookieBackup = jest.fn();
let appStateChangeListener: ((state: AppStateStatus) => void) | null = null;
const mockAppStateRemove = jest.fn();

jest.mock("@/shared/lib/cookie-backup", () => ({
  cookieBackupService: {
    clear: () => mockCookieClear(),
    backup: (input: unknown) => mockCookieBackup(input),
  },
}));

const mockInitConnection = jest.fn();
const mockFetchProducts = jest.fn();
const mockRequestPurchase = jest.fn();
const mockGetAvailablePurchases = jest.fn();
const mockFinishTransaction = jest.fn();
const mockIsUserCancelledError = jest.fn();

let updatedListener: ((purchase: unknown) => void) | null = null;
let errorListener: ((error: unknown) => void) | null = null;

jest.mock("expo-iap", () => ({
  initConnection: () => mockInitConnection(),
  fetchProducts: (input: unknown) => mockFetchProducts(input),
  requestPurchase: (input: unknown) => mockRequestPurchase(input),
  getAvailablePurchases: (input?: unknown) => mockGetAvailablePurchases(input),
  finishTransaction: (input: unknown) => mockFinishTransaction(input),
  isUserCancelledError: (error: unknown) => mockIsUserCancelledError(error),
  purchaseUpdatedListener: (cb: (purchase: unknown) => void) => {
    updatedListener = cb;
    return { remove: jest.fn() };
  },
  purchaseErrorListener: (cb: (error: unknown) => void) => {
    errorListener = cb;
    return { remove: jest.fn() };
  },
}));

jest.mock("react-native", () => ({
  Platform: { OS: "android" },
  AppState: {
    currentState: "active",
    addEventListener: (_event: string, cb: (state: AppStateStatus) => void) => {
      appStateChangeListener = cb;
      return { remove: mockAppStateRemove };
    },
  },
}));

const sendToWebView = jest.fn();
const baseContext = {
  sourceUrl: "https://www.recipio.kr/membership",
  webViewRef: { current: null },
  captureTargetRef: { current: null },
  sendToWebView,
};

const sendBilling = (payload: unknown, sourceUrl = baseContext.sourceUrl) =>
  billingHandler.handle(
    { type: "BILLING_REQUEST", payload },
    { ...baseContext, sourceUrl }
  );

beforeEach(() => {
  jest.resetAllMocks();
  jest.useRealTimers();
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
  appStateChangeListener = null;
  updatedListener = null;
  errorListener = null;
  mockInitConnection.mockResolvedValue(true);
  mockGetAvailablePurchases.mockResolvedValue([]);
  mockIsUserCancelledError.mockReturnValue(false);
  mockCookieClear.mockResolvedValue(undefined);
  mockCookieBackup.mockResolvedValue(undefined);
  androidBillingService.resetForTests();
  resetAuthStateHandlerForTests();
});

test("T-app-01: ignores billing requests from untrusted origins", async () => {
  await sendBilling(
    { v: 1, requestId: "req-1", sessionId: "sess-1", action: "CONNECT" },
    "https://recipio.kr.evil.example/membership"
  );

  expect(mockInitConnection).not.toHaveBeenCalled();
  expect(sendToWebView).not.toHaveBeenCalled();
});

test("T-app-02 & T-app-03: fetches Android subscription base-plan price+offerToken and one-time in-app products", async () => {
  mockFetchProducts.mockImplementation(async ({ type }: { type: string }) => {
    if (type === "subs") {
      return [
        {
          id: "plus_monthly",
          platform: "android",
          currency: "KRW",
          displayPrice: "₩0",
          subscriptionOffers: [
            {
              id: "promo-trial",
              basePlanIdAndroid: "monthly",
              offerTokenAndroid: "offer-promo",
              displayPrice: "₩0",
              currency: "KRW",
              price: 0,
              pricingPhasesAndroid: {
                pricingPhaseList: [
                  { recurrenceMode: 2, formattedPrice: "₩0" },
                  { recurrenceMode: 1, formattedPrice: "₩2,900" },
                ],
              },
            },
            {
              id: "",
              basePlanIdAndroid: "monthly",
              offerTokenAndroid: "offer-base-monthly",
              displayPrice: "₩2,900",
              currency: "KRW",
              price: 2900,
              pricingPhasesAndroid: {
                pricingPhaseList: [
                  { recurrenceMode: 1, formattedPrice: "₩2,900", priceCurrencyCode: "KRW" },
                ],
              },
            },
          ],
        },
      ];
    }
    return [
      {
        id: "lifetime",
        platform: "android",
        currency: "KRW",
        displayPrice: "₩39,000",
        price: 39000,
      },
    ];
  });

  await sendBilling({
    v: 1,
    requestId: "req-products",
    sessionId: "sess-1",
    action: "PRODUCTS",
    products: [
      { productId: "plus_monthly", type: "subs", basePlanId: "monthly" },
      { productId: "pro_annual", type: "subs", basePlanId: "annual" },
      { productId: "lifetime", type: "in-app" },
      { productId: "adfree_lifetime", type: "in-app" },
    ],
  });

  expect(sendToWebView).toHaveBeenCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-products",
    sessionId: "sess-1",
    action: "PRODUCTS",
    ok: true,
    data: {
      products: [
        {
          productId: "plus_monthly",
          type: "subs",
          basePlanId: "monthly",
          status: "available",
          displayPrice: "₩2,900",
          currency: "KRW",
          priceAmount: 2900,
          offerToken: "offer-base-monthly",
        },
        {
          productId: "pro_annual",
          type: "subs",
          basePlanId: "annual",
          status: "unavailable",
        },
        {
          productId: "lifetime",
          type: "in-app",
          status: "available",
          displayPrice: "₩39,000",
          currency: "KRW",
          priceAmount: 39000,
        },
        {
          productId: "adfree_lifetime",
          type: "in-app",
          status: "unavailable",
        },
      ],
    },
  });
});

test("T-app-04: opens Google Play subscription checkout with exact offerToken and obfuscatedAccountId and resolves PURCHASED receipt", async () => {
  androidBillingService.start();
  mockRequestPurchase.mockImplementation(async () => {
    updatedListener?.({
      id: "order-1",
      productId: "plus_monthly",
      purchaseToken: "gp-token-123",
      purchaseState: "purchased",
      obfuscatedAccountIdAndroid: "00000000-0000-4000-8000-000000000042",
      isAcknowledgedAndroid: false,
    });
    return null;
  });

  await sendBilling({
    v: 1,
    requestId: "req-buy",
    sessionId: "sess-1",
    action: "PURCHASE",
    intent: {
      checkoutId: 42,
      productId: "plus_monthly",
      type: "subs",
      basePlanId: "monthly",
      offerToken: "offer-base-monthly",
      accountId: "00000000-0000-4000-8000-000000000042",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  });

  expect(mockRequestPurchase).toHaveBeenCalledWith({
    type: "subs",
    request: {
      google: {
        skus: ["plus_monthly"],
        subscriptionOffers: [
          { sku: "plus_monthly", offerToken: "offer-base-monthly" },
        ],
        obfuscatedAccountId: "00000000-0000-4000-8000-000000000042",
      },
    },
  });

  const [, result] = sendToWebView.mock.calls[0];
  expect(result).toMatchObject({
    v: 1,
    requestId: "req-buy",
    sessionId: "sess-1",
    action: "PURCHASE",
    ok: true,
    data: {
      outcome: "PURCHASED",
      receipts: [
        {
          platform: "GOOGLE",
          productId: "plus_monthly",
          proof: "gp-token-123",
          state: "PURCHASED",
          checkoutId: 42,
          obfuscatedAccountId: "00000000-0000-4000-8000-000000000042",
        },
      ],
    },
  });
  expect(result.data.receipts[0].deliveryId).toBeTruthy();
  expect(mockFinishTransaction).not.toHaveBeenCalled();
});

test("T-app-05 & T-app-06: maps pending purchases to PENDING and user cancellation to CANCELLED", async () => {
  androidBillingService.start();

  mockRequestPurchase.mockImplementationOnce(async () => {
    updatedListener?.({
      id: "order-pending",
      productId: "lifetime",
      purchaseToken: "gp-token-pending",
      purchaseState: "pending",
    });
    return null;
  });

  await sendBilling({
    v: 1,
    requestId: "req-pending",
    sessionId: "sess-1",
    action: "PURCHASE",
    intent: {
      checkoutId: 43,
      productId: "lifetime",
      type: "in-app",
      accountId: "acc-43",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  });

  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-pending",
      ok: true,
      data: expect.objectContaining({
        outcome: "PENDING",
        receipts: [
          expect.objectContaining({
            proof: "gp-token-pending",
            state: "PENDING",
            checkoutId: 43,
          }),
        ],
      }),
    })
  );

  mockIsUserCancelledError.mockReturnValueOnce(true);
  mockRequestPurchase.mockImplementationOnce(async () => {
    errorListener?.({ code: "user-cancelled", message: "Cancelled" });
    return null;
  });

  await sendBilling({
    v: 1,
    requestId: "req-cancel",
    sessionId: "sess-1",
    action: "PURCHASE",
    intent: {
      checkoutId: 44,
      productId: "lifetime",
      type: "in-app",
      accountId: "acc-44",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  });

  expect(sendToWebView).toHaveBeenLastCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-cancel",
    sessionId: "sess-1",
    action: "PURCHASE",
    ok: true,
    data: {
      outcome: "CANCELLED",
      receipts: [],
    },
  });
});

test("T-app-07: blocks expired checkout or missing subscription offerToken before opening store", async () => {
  await sendBilling({
    v: 1,
    requestId: "req-expired",
    sessionId: "sess-1",
    action: "PURCHASE",
    intent: {
      checkoutId: 50,
      productId: "lifetime",
      type: "in-app",
      accountId: "acc-50",
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
    },
  });

  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-expired",
      ok: false,
      error: expect.objectContaining({ code: "EXPIRED_CHECKOUT" }),
    })
  );

  await sendBilling({
    v: 1,
    requestId: "req-no-offer",
    sessionId: "sess-1",
    action: "PURCHASE",
    intent: {
      checkoutId: 51,
      productId: "plus_monthly",
      type: "subs",
      basePlanId: "monthly",
      accountId: "acc-51",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  });

  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-no-offer",
      ok: false,
      error: expect.objectContaining({ code: "OFFER_UNAVAILABLE" }),
    })
  );
  expect(mockRequestPurchase).not.toHaveBeenCalled();
});

test("T-app-08 & T-app-09: buffers early purchase updates and unacknowledged purchases until CONNECT, and FINISH does not call finishTransaction on Android", async () => {
  androidBillingService.start();

  updatedListener?.({
    id: "early-1",
    productId: "plus_monthly",
    purchaseToken: "gp-token-early",
    purchaseState: "purchased",
    isAcknowledgedAndroid: false,
  });

  mockGetAvailablePurchases.mockResolvedValue([
    {
      id: "avail-unack",
      productId: "pro_annual",
      purchaseToken: "gp-token-unack",
      purchaseState: "purchased",
      isAcknowledgedAndroid: false,
      isSuspendedAndroid: false,
    },
    {
      id: "avail-suspended",
      productId: "plus_monthly",
      purchaseToken: "gp-token-suspended",
      purchaseState: "purchased",
      isAcknowledgedAndroid: false,
      isSuspendedAndroid: true,
    },
    {
      id: "avail-ack",
      productId: "lifetime",
      purchaseToken: "gp-token-already-ack",
      purchaseState: "purchased",
      isAcknowledgedAndroid: true,
      isSuspendedAndroid: false,
    },
  ]);

  await sendBilling({
    v: 1,
    requestId: "req-connect",
    sessionId: "sess-connect",
    action: "CONNECT",
  });

  const deliveryCall = sendToWebView.mock.calls.find(
    ([type]) => type === "BILLING_DELIVERY"
  );
  expect(deliveryCall).toBeDefined();
  const deliveredProofs = deliveryCall![1].receipts.map(
    (r: { proof: string }) => r.proof
  );
  expect(deliveredProofs).toEqual(["gp-token-early", "gp-token-unack"]);

  const deliveryId = deliveryCall![1].receipts[0].deliveryId;
  await sendBilling({
    v: 1,
    requestId: "req-finish",
    sessionId: "sess-connect",
    action: "FINISH",
    deliveryId,
  });

  expect(mockFinishTransaction).not.toHaveBeenCalled();
  expect(sendToWebView).toHaveBeenLastCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-finish",
    sessionId: "sess-connect",
    action: "FINISH",
    ok: true,
    data: { deliveryId, finished: true },
  });
});

test("T-app-10: RESTORE returns all owned active purchased receipts including already acknowledged ones, excluding suspended subscriptions", async () => {
  mockGetAvailablePurchases.mockResolvedValue([
    {
      id: "owned-1",
      productId: "plus_monthly",
      purchaseToken: "gp-token-owned",
      purchaseState: "purchased",
      isAcknowledgedAndroid: true,
      isSuspendedAndroid: false,
    },
    {
      id: "suspended-1",
      productId: "pro_annual",
      purchaseToken: "gp-token-susp",
      purchaseState: "purchased",
      isAcknowledgedAndroid: true,
      isSuspendedAndroid: true,
    },
  ]);

  await sendBilling({
    v: 1,
    requestId: "req-restore",
    sessionId: "sess-restore",
    action: "RESTORE",
  });

  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-restore",
      action: "RESTORE",
      ok: true,
      data: {
        receipts: [
          expect.objectContaining({
            platform: "GOOGLE",
            productId: "plus_monthly",
            proof: "gp-token-owned",
            state: "PURCHASED",
          }),
        ],
      },
    })
  );
});

test("T-app-12: holds background BILLING_DELIVERY while WebView is on an external OAuth page and flushes on return to recipio.kr", async () => {
  await sendBilling({
    v: 1,
    requestId: "req-connect-nav",
    sessionId: "sess-nav",
    action: "CONNECT",
  });
  sendToWebView.mockClear();

  androidBillingService.onWebViewUrlChange("https://accounts.kakao.com/login");
  updatedListener?.({
    id: "delayed-1",
    productId: "plus_monthly",
    purchaseToken: "gp-token-delayed",
    purchaseState: "purchased",
    isAcknowledgedAndroid: false,
  });

  expect(sendToWebView).not.toHaveBeenCalled();

  androidBillingService.onWebViewUrlChange("https://www.recipio.kr/membership");
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_DELIVERY",
    expect.objectContaining({
      sessionId: "sess-nav",
      receipts: [
        expect.objectContaining({
          proof: "gp-token-delayed",
          state: "PURCHASED",
        }),
      ],
    })
  );
});

test("T-app-13: passes existing purchaseToken and subscriptionProductReplacementParams on deferred subscription replacement", async () => {
  androidBillingService.start();
  mockGetAvailablePurchases.mockResolvedValue([
    {
      id: "order-old",
      productId: "plus_monthly",
      purchaseToken: "gp-token-monthly-old",
      purchaseState: "purchased",
      isAcknowledgedAndroid: true,
      isSuspendedAndroid: false,
    },
  ]);
  mockRequestPurchase.mockImplementation(async () => {
    updatedListener?.({
      id: "order-old",
      productId: "plus_monthly",
      purchaseToken: "gp-token-monthly-old",
      purchaseState: "purchased",
      obfuscatedAccountIdAndroid: "acc-99",
    });
    return null;
  });

  await sendBilling({
    v: 1,
    requestId: "req-replace",
    sessionId: "sess-replace",
    action: "PURCHASE",
    intent: {
      checkoutId: 87,
      productId: "pro_annual",
      type: "subs",
      basePlanId: "annual",
      offerToken: "offer-base-annual",
      accountId: "acc-99",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      replaceProductId: "plus_monthly",
      googleReplacementMode: "DEFERRED",
    },
  });

  expect(mockRequestPurchase).toHaveBeenCalledWith({
    type: "subs",
    request: {
      google: {
        skus: ["pro_annual"],
        subscriptionOffers: [{ sku: "pro_annual", offerToken: "offer-base-annual" }],
        obfuscatedAccountId: "acc-99",
        purchaseToken: "gp-token-monthly-old",
        subscriptionProductReplacementParams: {
          oldProductId: "plus_monthly",
          replacementMode: "deferred",
        },
      },
    },
  });
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-replace",
      ok: true,
      data: expect.objectContaining({
        outcome: "PURCHASED",
        receipts: [
          expect.objectContaining({
            proof: "gp-token-monthly-old",
            checkoutId: 87,
          }),
        ],
      }),
    })
  );
});

test("T-app-14: resolves empty PURCHASED receipts when deferred replacement completes without updated purchases", async () => {
  androidBillingService.start();
  mockGetAvailablePurchases.mockResolvedValue([
    {
      id: "order-old",
      productId: "plus_monthly",
      purchaseToken: "gp-token-monthly-old",
      purchaseState: "purchased",
      isAcknowledgedAndroid: true,
      isSuspendedAndroid: false,
    },
  ]);
  mockRequestPurchase.mockResolvedValue([]);

  await sendBilling({
    v: 1,
    requestId: "req-replace-empty",
    sessionId: "sess-replace",
    action: "PURCHASE",
    intent: {
      checkoutId: 88,
      productId: "pro_annual",
      type: "subs",
      basePlanId: "annual",
      offerToken: "offer-base-annual",
      accountId: "acc-99",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      replaceProductId: "plus_monthly",
      googleReplacementMode: "DEFERRED",
    },
  });

  expect(sendToWebView).toHaveBeenLastCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-replace-empty",
    sessionId: "sess-replace",
    action: "PURCHASE",
    ok: true,
    data: {
      outcome: "PURCHASED",
      receipts: [],
    },
  });
});

test("T-app-15: rejects subscription replacement when existing token is missing or replacement mode is unsupported", async () => {
  await sendBilling({
    v: 1,
    requestId: "req-replace-bad-mode",
    sessionId: "sess-replace",
    action: "PURCHASE",
    intent: {
      checkoutId: 89,
      productId: "pro_annual",
      type: "subs",
      basePlanId: "annual",
      offerToken: "offer-base-annual",
      accountId: "acc-99",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      replaceProductId: "plus_monthly",
      googleReplacementMode: 99,
    },
  });

  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-replace-bad-mode",
      ok: false,
      error: expect.objectContaining({ code: "INVALID_REQUEST" }),
    })
  );

  mockGetAvailablePurchases.mockResolvedValue([]);
  await sendBilling({
    v: 1,
    requestId: "req-replace-missing",
    sessionId: "sess-replace",
    action: "PURCHASE",
    intent: {
      checkoutId: 90,
      productId: "pro_annual",
      type: "subs",
      basePlanId: "annual",
      offerToken: "offer-base-annual",
      accountId: "acc-99",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      replaceProductId: "plus_monthly",
      googleReplacementMode: "DEFERRED",
    },
  });

  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-replace-missing",
      ok: false,
      error: expect.objectContaining({ code: "OFFER_UNAVAILABLE" }),
    })
  );
  expect(mockRequestPurchase).not.toHaveBeenCalled();
});

test("T-app-16: formats failed Google Play purchase error in polite 해요체", async () => {
  androidBillingService.start();
  mockRequestPurchase.mockImplementation(async () => {
    errorListener?.({ code: "payment-declined", message: "Declined" });
    return null;
  });

  await sendBilling({
    v: 1,
    requestId: "req-fail-tone",
    sessionId: "sess-1",
    action: "PURCHASE",
    intent: {
      checkoutId: 91,
      productId: "lifetime",
      type: "in-app",
      accountId: "acc-91",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  });

  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-fail-tone",
      ok: false,
      error: {
        code: "PURCHASE_FAILED",
        message: "Google Play 결제를 완료하지 못했어요.",
      },
    })
  );
});

const flushMicrotasks = async () => {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const sendPurchase = (
  requestId: string,
  intentOverrides: Record<string, unknown> = {},
  sessionId = "sess-1"
) =>
  sendBilling({
    v: 1,
    requestId,
    sessionId,
    action: "PURCHASE",
    intent: {
      checkoutId: 100,
      productId: "lifetime",
      type: "in-app",
      accountId: "acc-100",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      ...intentOverrides,
    },
  });

const replaceIntent = (overrides: Record<string, unknown> = {}) => ({
  productId: "pro_annual",
  type: "subs",
  basePlanId: "annual",
  offerToken: "offer-annual",
  replaceProductId: "plus_monthly",
  googleReplacementMode: "DEFERRED",
  ...overrides,
});

test("reconnects once on disconnect error during fetchProducts and resets connection on purchase disconnect", async () => {
  const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  mockFetchProducts
    .mockRejectedValueOnce({ code: "service-disconnected", message: "disconnected" })
    .mockResolvedValueOnce([{ id: "lifetime", platform: "android", currency: "KRW", displayPrice: "₩39,000", price: 39000 }]);

  await sendBilling({
    v: 1,
    requestId: "req-products-retry",
    sessionId: "sess-1",
    action: "PRODUCTS",
    products: [{ productId: "lifetime", type: "in-app" }],
  });
  expect(mockInitConnection).toHaveBeenCalledTimes(2);
  expect(mockFetchProducts).toHaveBeenCalledTimes(2);
  expect(sendToWebView).toHaveBeenLastCalledWith("BILLING_RESULT", expect.objectContaining({ requestId: "req-products-retry", ok: true }));

  mockRequestPurchase.mockRejectedValueOnce({ code: "E_CONNECTION_CLOSED" });
  await sendPurchase("req-buy-disconnect", { checkoutId: 101 });
  await sendBilling({ v: 1, requestId: "req-restore-reconnect", sessionId: "sess-1", action: "RESTORE" });
  expect(mockInitConnection).toHaveBeenCalledTimes(3);
  warnSpy.mockRestore();
});

test("rejects concurrent PURCHASE synchronously while ensureConnected or replacement lookup awaits", async () => {
  const connectDeferred = createDeferred<boolean>();
  mockInitConnection.mockReturnValueOnce(connectDeferred.promise);
  mockRequestPurchase.mockImplementationOnce(async () => {
    updatedListener?.({ id: "o-1", productId: "lifetime", purchaseToken: "gp-1", purchaseState: "purchased" });
    return null;
  });

  const first = sendPurchase("req-first", { checkoutId: 102 });
  await sendPurchase("req-dup-connect", { checkoutId: 103 });
  expect(mockInitConnection).toHaveBeenCalledTimes(1);
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({ requestId: "req-dup-connect", ok: false, error: expect.objectContaining({ code: "PURCHASE_IN_PROGRESS" }) })
  );
  connectDeferred.resolve(true);
  await first;

  const ownedDeferred = createDeferred<unknown[]>();
  mockGetAvailablePurchases.mockReturnValueOnce(ownedDeferred.promise);
  mockRequestPurchase.mockResolvedValueOnce([]);
  const replaceFirst = sendPurchase("req-replace-first", replaceIntent({ checkoutId: 104, accountId: "acc-102" }));
  await flushMicrotasks();

  await sendPurchase("req-dup-replace", { checkoutId: 105, accountId: "acc-102" });
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({ requestId: "req-dup-replace", ok: false, error: expect.objectContaining({ code: "PURCHASE_IN_PROGRESS" }) })
  );
  ownedDeferred.resolve([{ id: "o-old", productId: "plus_monthly", purchaseToken: "gp-old", purchaseState: "purchased", obfuscatedAccountIdAndroid: "acc-102" }]);
  await replaceFirst;
});

test("ignores delayed requestPurchase rejection from an earlier finished attempt", async () => {
  const firstRequest = createDeferred<unknown>();
  mockRequestPurchase.mockReturnValueOnce(firstRequest.promise).mockReturnValueOnce(new Promise(() => undefined));

  const first = sendPurchase("req-old", { checkoutId: 106 });
  await flushMicrotasks();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);

  mockIsUserCancelledError.mockReturnValueOnce(true);
  errorListener?.({ code: "user-cancelled" });
  await first;

  const second = sendPurchase("req-new", { checkoutId: 107 });
  await flushMicrotasks();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(2);

  firstRequest.reject({ code: "purchase-error", message: "stale failure" });
  await flushMicrotasks();

  updatedListener?.({ id: "o-new", productId: "lifetime", purchaseToken: "gp-new", purchaseState: "purchased" });
  await second;
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-new",
      ok: true,
      data: expect.objectContaining({ outcome: "PURCHASED", receipts: [expect.objectContaining({ proof: "gp-new", checkoutId: 107 })] }),
    })
  );
});

test.each([
  ["unknown state", { purchaseState: "unknown", purchaseToken: "gp-u" }],
  ["empty token", { purchaseState: "purchased", purchaseToken: "   " }],
  ["suspended purchase", { purchaseState: "purchased", purchaseToken: "gp-s", isSuspendedAndroid: true }],
])("releases activePurchase with PURCHASE_FAILED when update has %s", async (_label, patch) => {
  const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  mockRequestPurchase
    .mockImplementationOnce(async () => {
      updatedListener?.({ id: "o-bad", productId: "lifetime", ...patch });
      return null;
    })
    .mockImplementationOnce(async () => {
      updatedListener?.({ id: "o-ok", productId: "lifetime", purchaseToken: "gp-ok", purchaseState: "purchased" });
      return null;
    });

  await sendPurchase("req-bad-update", { checkoutId: 108 });
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({ requestId: "req-bad-update", ok: false, error: expect.objectContaining({ code: "PURCHASE_FAILED" }) })
  );
  await sendPurchase("req-after-bad-update", { checkoutId: 109 });
  expect(sendToWebView).toHaveBeenLastCalledWith("BILLING_RESULT", expect.objectContaining({ requestId: "req-after-bad-update", ok: true }));
  warnSpy.mockRestore();
});

test("clears activePurchase on CONNECT with new sessionId and routes mismatched-session receipts to BILLING_DELIVERY", async () => {
  await sendBilling({ v: 1, requestId: "req-c1", sessionId: "sess-1", action: "CONNECT" });
  mockRequestPurchase.mockReturnValue(new Promise(() => undefined));

  const firstPurchase = sendPurchase("req-p1", { checkoutId: 110 }, "sess-1");
  await flushMicrotasks();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  sendToWebView.mockClear();

  await sendBilling({ v: 1, requestId: "req-c2", sessionId: "sess-2", action: "CONNECT" });
  await firstPurchase;
  updatedListener?.({ id: "o-reload", productId: "lifetime", purchaseToken: "gp-reload", purchaseState: "purchased" });
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_DELIVERY",
    expect.objectContaining({ sessionId: "sess-2", receipts: [expect.objectContaining({ proof: "gp-reload" })] })
  );

  sendToWebView.mockClear();
  const staleSessionPurchase = sendPurchase("req-p-stale", { checkoutId: 111 }, "sess-1");
  await flushMicrotasks();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(2);
  updatedListener?.({ id: "o-stale", productId: "lifetime", purchaseToken: "gp-stale", purchaseState: "purchased" });
  await staleSessionPurchase;
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_DELIVERY",
    expect.objectContaining({ sessionId: "sess-2", receipts: [expect.objectContaining({ proof: "gp-stale", checkoutId: 111 })] })
  );
});

test("releases activePurchase after 310s safety timeout when listener callbacks never fire", async () => {
  jest.useFakeTimers();
  const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  mockRequestPurchase.mockReturnValueOnce(new Promise(() => undefined));

  const pendingPurchase = sendPurchase("req-timeout", { checkoutId: 112 });
  await flushMicrotasks();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);

  jest.advanceTimersByTime(310_000);
  await pendingPurchase;
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({ requestId: "req-timeout", ok: false, error: expect.objectContaining({ code: "STORE_UNAVAILABLE" }) })
  );
  warnSpy.mockRestore();
});

test("re-queries unacknowledged purchases with deduplication on foreground resume when connected", async () => {
  const Harness = () => {
    useAndroidBillingLifecycle("https://www.recipio.kr/membership");
    return null;
  };
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(Harness));
  });

  appStateChangeListener?.("background");
  appStateChangeListener?.("active");
  await flushMicrotasks();
  expect(mockGetAvailablePurchases).not.toHaveBeenCalled();

  await sendBilling({ v: 1, requestId: "req-connect-fg", sessionId: "sess-fg", action: "CONNECT" });
  mockGetAvailablePurchases.mockClear();
  sendToWebView.mockClear();

  const queryDeferred = createDeferred<unknown[]>();
  mockGetAvailablePurchases.mockReturnValueOnce(queryDeferred.promise);
  appStateChangeListener?.("active");
  expect(mockGetAvailablePurchases).not.toHaveBeenCalled();

  appStateChangeListener?.("background");
  appStateChangeListener?.("active");
  void androidBillingService.refreshPendingDeliveries();
  await flushMicrotasks();
  expect(mockGetAvailablePurchases).toHaveBeenCalledTimes(1);

  queryDeferred.resolve([{ id: "fg-1", productId: "plus_monthly", purchaseToken: "gp-fg", purchaseState: "purchased", isAcknowledgedAndroid: false }]);
  await flushMicrotasks();
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_DELIVERY",
    expect.objectContaining({ sessionId: "sess-fg", receipts: [expect.objectContaining({ proof: "gp-fg" })] })
  );

  appStateChangeListener?.("inactive");
  appStateChangeListener?.("active");
  await flushMicrotasks();
  expect(mockGetAvailablePurchases).toHaveBeenCalledTimes(2);

  await act(async () => {
    tree.unmount();
  });
  expect(mockAppStateRemove).toHaveBeenCalledTimes(1);
});

test("clears buffered deliveries, finished proofs, and activePurchase on logout", async () => {
  await sendBilling({ v: 1, requestId: "req-connect-logout", sessionId: "sess-logout", action: "CONNECT" });
  androidBillingService.onWebViewUrlChange("https://accounts.kakao.com/login");
  updatedListener?.({ id: "p-buf", productId: "plus_monthly", purchaseToken: "gp-buf", purchaseState: "purchased", isAcknowledgedAndroid: false });
  updatedListener?.({ id: "p-fin", productId: "pro_annual", purchaseToken: "gp-fin", purchaseState: "purchased", isAcknowledgedAndroid: false });
  androidBillingService.onWebViewUrlChange("https://www.recipio.kr/membership");
  const delivery = sendToWebView.mock.calls.find(([type]) => type === "BILLING_DELIVERY")![1];
  const finishedReceipt = delivery.receipts.find((r: { proof: string }) => r.proof === "gp-fin");
  await sendBilling({ v: 1, requestId: "req-fin", sessionId: "sess-logout", action: "FINISH", deliveryId: finishedReceipt.deliveryId });

  mockRequestPurchase.mockReturnValueOnce(new Promise(() => undefined));
  const pendingPurchase = sendPurchase("req-active-logout", { checkoutId: 113 }, "sess-logout");
  await flushMicrotasks();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  sendToWebView.mockClear();

  await authStateHandler.handle({ type: "AUTH_STATE_CHANGED", payload: { event: "logout" } });
  await pendingPurchase;
  expect(mockCookieClear).toHaveBeenCalledTimes(1);
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({ requestId: "req-active-logout", ok: false, error: expect.objectContaining({ code: "PURCHASE_FAILED" }) })
  );

  sendToWebView.mockClear();
  androidBillingService.onWebViewUrlChange("https://www.recipio.kr/membership");
  expect(sendToWebView).not.toHaveBeenCalled();

  updatedListener?.({ id: "p-fin-2", productId: "pro_annual", purchaseToken: "gp-fin", purchaseState: "purchased", isAcknowledgedAndroid: false });
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_DELIVERY", expect.objectContaining({ receipts: [expect.objectContaining({ proof: "gp-fin" })] }));
});

test("matches replacement token against obfuscatedAccountIdAndroid when present", async () => {
  mockGetAvailablePurchases.mockResolvedValueOnce([
    { id: "o-other", productId: "plus_monthly", purchaseToken: "gp-other", purchaseState: "purchased", obfuscatedAccountIdAndroid: "acc-other" },
  ]);
  await sendPurchase("req-wrong-acc", replaceIntent({ checkoutId: 114, accountId: "acc-mine" }), "sess-replace");
  expect(mockRequestPurchase).not.toHaveBeenCalled();
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({ requestId: "req-wrong-acc", ok: false, error: expect.objectContaining({ code: "OFFER_UNAVAILABLE" }) })
  );

  mockGetAvailablePurchases.mockResolvedValueOnce([
    { id: "o-other", productId: "plus_monthly", purchaseToken: "gp-other", purchaseState: "purchased", obfuscatedAccountIdAndroid: "acc-other" },
    { id: "o-mine", productId: "plus_monthly", purchaseToken: "gp-mine", purchaseState: "purchased", obfuscatedAccountIdAndroid: "acc-mine" },
  ]);
  mockRequestPurchase.mockResolvedValueOnce([]);
  await sendPurchase("req-right-acc", replaceIntent({ checkoutId: 115, accountId: "  acc-mine  " }), "sess-replace");
  expect(mockRequestPurchase).toHaveBeenCalledWith(
    expect.objectContaining({ request: { google: expect.objectContaining({ purchaseToken: "gp-mine", obfuscatedAccountId: "acc-mine" }) } })
  );
});

test("waits for purchaseUpdatedListener on non-deferred replacement when requestPurchase resolves empty", async () => {
  mockGetAvailablePurchases.mockResolvedValueOnce([
    { id: "o-old", productId: "plus_monthly", purchaseToken: "gp-old", purchaseState: "purchased", obfuscatedAccountIdAndroid: "acc-116" },
  ]);
  mockRequestPurchase.mockResolvedValueOnce([]);

  let settled = false;
  const purchasePromise = sendPurchase(
    "req-replace-immediate",
    replaceIntent({ checkoutId: 116, accountId: "acc-116", googleReplacementMode: "WITH_TIME_PRORATION" }),
    "sess-replace"
  ).then(() => {
    settled = true;
  });

  await flushMicrotasks();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  expect(settled).toBe(false);

  updatedListener?.({ id: "o-upgraded", productId: "pro_annual", purchaseToken: "gp-upgraded", purchaseState: "purchased" });
  await purchasePromise;
  expect(settled).toBe(true);
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({ requestId: "req-replace-immediate", ok: true, data: expect.objectContaining({ receipts: [expect.objectContaining({ proof: "gp-upgraded" })] }) })
  );
});

test("does not buffer already acknowledged purchases during RESTORE", async () => {
  await sendBilling({ v: 1, requestId: "req-connect-restore", sessionId: "sess-restore", action: "CONNECT" });
  sendToWebView.mockClear();
  mockGetAvailablePurchases.mockResolvedValueOnce([
    { id: "o-ack", productId: "plus_monthly", purchaseToken: "gp-ack", purchaseState: "purchased", isAcknowledgedAndroid: true },
    { id: "o-unack", productId: "lifetime", purchaseToken: "gp-unack", purchaseState: "purchased", isAcknowledgedAndroid: false },
  ]);

  await sendBilling({ v: 1, requestId: "req-restore-buffer", sessionId: "sess-restore", action: "RESTORE" });
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-restore-buffer",
      ok: true,
      data: { receipts: [expect.objectContaining({ proof: "gp-ack" }), expect.objectContaining({ proof: "gp-unack" })] },
    })
  );

  sendToWebView.mockClear();
  androidBillingService.onWebViewUrlChange("https://www.recipio.kr/membership");
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_DELIVERY", expect.objectContaining({ receipts: [expect.objectContaining({ proof: "gp-unack" })] }));
});

test("trims obfuscatedAccountId, rejects values over 64 UTF-8 bytes or chars, and warns with error code only", async () => {
  const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  for (const accountId of ["a".repeat(65), "가".repeat(22)]) {
    await sendPurchase("req-invalid-account", { checkoutId: 117, accountId });
    expect(sendToWebView).toHaveBeenLastCalledWith(
      "BILLING_RESULT",
      expect.objectContaining({ requestId: "req-invalid-account", ok: false, error: expect.objectContaining({ code: "INVALID_REQUEST" }) })
    );
  }
  expect(mockRequestPurchase).not.toHaveBeenCalled();

  mockRequestPurchase.mockImplementationOnce(async () => {
    errorListener?.({ code: "PaymentDeclined", message: "sensitive-token-secret", purchaseToken: "sensitive-token-secret" });
    return null;
  });
  await sendPurchase("req-trimmed-account", { checkoutId: 118, accountId: "  acc-trimmed  " });
  expect(mockRequestPurchase).toHaveBeenCalledWith(
    expect.objectContaining({ request: { google: expect.objectContaining({ obfuscatedAccountId: "acc-trimmed" }) } })
  );
  expect(warnSpy).toHaveBeenCalledWith("[AndroidBilling] purchase failed", "payment-declined");
  expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("sensitive-token-secret");
  warnSpy.mockRestore();
});

test("T-16: refreshes and delivers unacknowledged Android purchases when network transitions from offline to online", async () => {
  const Harness = ({ isOffline }: { isOffline: boolean }) => {
    useAndroidBillingLifecycle("https://www.recipio.kr/membership", isOffline);
    return null;
  };
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(Harness, { isOffline: false }));
  });

  await sendBilling({
    v: 1,
    requestId: "req-connect-net",
    sessionId: "sess-net",
    action: "CONNECT",
  });
  mockGetAvailablePurchases.mockClear();
  sendToWebView.mockClear();

  await act(async () => {
    tree.update(React.createElement(Harness, { isOffline: true }));
  });
  await flushMicrotasks();
  expect(mockGetAvailablePurchases).not.toHaveBeenCalled();

  mockGetAvailablePurchases.mockResolvedValueOnce([
    {
      id: "net-1",
      productId: "plus_monthly",
      purchaseToken: "gp-net-recovery",
      purchaseState: "purchased",
      isAcknowledgedAndroid: false,
    },
  ]);

  await act(async () => {
    tree.update(React.createElement(Harness, { isOffline: false }));
  });
  await flushMicrotasks();

  expect(mockGetAvailablePurchases).toHaveBeenCalledTimes(1);
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_DELIVERY",
    expect.objectContaining({
      sessionId: "sess-net",
      receipts: [expect.objectContaining({ proof: "gp-net-recovery" })],
    })
  );

  await act(async () => {
    tree.unmount();
  });
});

test("T-17: resets Android billing state on account-switching login while preserving state on same-user re-login and token refresh", async () => {
  const logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);

  await authStateHandler.handle({
    type: "AUTH_STATE_CHANGED",
    payload: { event: "login", userId: "user-a" },
  });
  await sendBilling({
    v: 1,
    requestId: "req-connect-switch",
    sessionId: "sess-a",
    action: "CONNECT",
  });

  androidBillingService.onWebViewUrlChange("https://accounts.kakao.com/login");
  updatedListener?.({
    id: "p-buf-a",
    productId: "plus_monthly",
    purchaseToken: "gp-buf-a",
    purchaseState: "purchased",
    isAcknowledgedAndroid: false,
  });
  updatedListener?.({
    id: "p-fin-a",
    productId: "pro_annual",
    purchaseToken: "gp-fin-a",
    purchaseState: "purchased",
    isAcknowledgedAndroid: false,
  });
  androidBillingService.onWebViewUrlChange("https://www.recipio.kr/membership");
  const delivery = sendToWebView.mock.calls.find(([type]) => type === "BILLING_DELIVERY")![1];
  const finishedReceipt = delivery.receipts.find((r: { proof: string }) => r.proof === "gp-fin-a");
  await sendBilling({
    v: 1,
    requestId: "req-fin-a",
    sessionId: "sess-a",
    action: "FINISH",
    deliveryId: finishedReceipt.deliveryId,
  });

  mockRequestPurchase.mockReturnValue(new Promise(() => undefined));
  const activeAttempt = sendPurchase("req-active-a", { checkoutId: 201 }, "sess-a");
  await flushMicrotasks();
  sendToWebView.mockClear();

  await authStateHandler.handle({
    type: "AUTH_STATE_CHANGED",
    payload: { event: "login", userId: "user-a" },
  });
  await authStateHandler.handle({
    type: "AUTH_STATE_CHANGED",
    payload: { event: "refresh" },
  });
  await flushMicrotasks();
  expect(sendToWebView).not.toHaveBeenCalled();

  await authStateHandler.handle({
    type: "AUTH_STATE_CHANGED",
    payload: { event: "login", userId: "user-b" },
  });
  await activeAttempt;
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-active-a",
      ok: false,
      error: expect.objectContaining({ code: "PURCHASE_FAILED" }),
    })
  );

  sendToWebView.mockClear();
  androidBillingService.onWebViewUrlChange("https://www.recipio.kr/membership");
  expect(sendToWebView).not.toHaveBeenCalled();

  updatedListener?.({
    id: "p-fin-a-reused",
    productId: "pro_annual",
    purchaseToken: "gp-fin-a",
    purchaseState: "purchased",
    isAcknowledgedAndroid: false,
  });
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_DELIVERY",
    expect.objectContaining({
      receipts: [expect.objectContaining({ proof: "gp-fin-a" })],
    })
  );

  const legacyAttempt = sendPurchase("req-active-b", { checkoutId: 202 }, "sess-a");
  await flushMicrotasks();
  sendToWebView.mockClear();
  await authStateHandler.handle({
    type: "AUTH_STATE_CHANGED",
    payload: { event: "login" },
  });
  await legacyAttempt;
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-active-b",
      ok: false,
      error: expect.objectContaining({ code: "PURCHASE_FAILED" }),
    })
  );
  logSpy.mockRestore();
});

test("T-18: accepts Google Play numeric replacementMode enum values (including DEFERRED=6) and rejects invalid numeric modes", async () => {
  androidBillingService.start();

  mockGetAvailablePurchases.mockResolvedValueOnce([
    {
      id: "order-old-deferred",
      productId: "plus_monthly",
      purchaseToken: "gp-token-old-6",
      purchaseState: "purchased",
      isAcknowledgedAndroid: true,
      isSuspendedAndroid: false,
    },
  ]);
  mockRequestPurchase.mockResolvedValueOnce([]);

  await sendPurchase(
    "req-replace-numeric-deferred",
    replaceIntent({
      checkoutId: 301,
      accountId: "acc-301",
      googleReplacementMode: 6,
    }),
    "sess-replace"
  );

  expect(mockRequestPurchase).toHaveBeenLastCalledWith({
    type: "subs",
    request: {
      google: {
        skus: ["pro_annual"],
        subscriptionOffers: [{ sku: "pro_annual", offerToken: "offer-annual" }],
        obfuscatedAccountId: "acc-301",
        purchaseToken: "gp-token-old-6",
        subscriptionProductReplacementParams: {
          oldProductId: "plus_monthly",
          replacementMode: "deferred",
        },
      },
    },
  });
  expect(sendToWebView).toHaveBeenLastCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-replace-numeric-deferred",
    sessionId: "sess-replace",
    action: "PURCHASE",
    ok: true,
    data: {
      outcome: "PURCHASED",
      receipts: [],
    },
  });

  const numericModeCases: [number, string][] = [
    [1, "with-time-proration"],
    [2, "charge-prorated-price"],
    [3, "without-proration"],
    [5, "charge-full-price"],
  ];

  for (const [modeNumber, expectedMode] of numericModeCases) {
    mockGetAvailablePurchases.mockResolvedValueOnce([
      {
        id: `order-old-${modeNumber}`,
        productId: "plus_monthly",
        purchaseToken: `gp-token-old-${modeNumber}`,
        purchaseState: "purchased",
        isAcknowledgedAndroid: true,
        isSuspendedAndroid: false,
      },
    ]);
    mockRequestPurchase.mockImplementationOnce(async () => {
      updatedListener?.({
        id: `order-new-${modeNumber}`,
        productId: "pro_annual",
        purchaseToken: `gp-token-new-${modeNumber}`,
        purchaseState: "purchased",
      });
      return null;
    });

    await sendPurchase(
      `req-replace-num-${modeNumber}`,
      replaceIntent({
        checkoutId: 310 + modeNumber,
        accountId: `acc-${modeNumber}`,
        googleReplacementMode: modeNumber,
      }),
      "sess-replace"
    );

    expect(mockRequestPurchase).toHaveBeenLastCalledWith(
      expect.objectContaining({
        request: {
          google: expect.objectContaining({
            subscriptionProductReplacementParams: {
              oldProductId: "plus_monthly",
              replacementMode: expectedMode,
            },
          }),
        },
      })
    );
  }

  mockRequestPurchase.mockClear();
  for (const invalidMode of [0, 4, -1, 99, "UNKNOWN_REPLACEMENT_MODE"]) {
    await sendPurchase(
      `req-replace-invalid-${String(invalidMode)}`,
      replaceIntent({
        checkoutId: 350,
        accountId: "acc-350",
        googleReplacementMode: invalidMode,
      }),
      "sess-replace"
    );
    expect(sendToWebView).toHaveBeenLastCalledWith(
      "BILLING_RESULT",
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: "INVALID_REQUEST" }),
      })
    );
  }
  expect(mockRequestPurchase).not.toHaveBeenCalled();
});

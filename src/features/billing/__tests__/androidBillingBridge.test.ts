import { Platform } from "react-native";
import { billingHandler } from "@/features/bridge/model/handlers/billingHandler";
import { androidBillingService } from "@/features/billing";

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

jest.mock("react-native", () => ({ Platform: { OS: "android" } }));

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
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  updatedListener = null;
  errorListener = null;
  mockInitConnection.mockResolvedValue(true);
  mockGetAvailablePurchases.mockResolvedValue([]);
  mockIsUserCancelledError.mockReturnValue(false);
  androidBillingService.resetForTests();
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
      googleReplacementMode: 6,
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

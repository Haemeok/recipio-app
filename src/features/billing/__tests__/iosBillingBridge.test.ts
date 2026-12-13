import React from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import TestRenderer, { act } from "react-test-renderer";
import { iosBillingService, useBillingLifecycle } from "@/features/billing";
import {
  authStateHandler,
  resetAuthStateHandlerForTests,
} from "@/features/bridge/model/handlers/authStateHandler";
import { billingHandler } from "@/features/bridge/model/handlers/billingHandler";

const mockCookieClear = jest.fn();
const mockCookieBackup = jest.fn();
const mockAppStateRemove = jest.fn();
let appStateChangeListener: ((state: AppStateStatus) => void) | null = null;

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
const mockGetPendingTransactionsIOS = jest.fn();
const mockShowManageSubscriptionsIOS = jest.fn();
const mockSyncIOS = jest.fn();
const mockFinishTransaction = jest.fn();
const mockIsUserCancelledError = jest.fn();
const mockPurchaseUpdatedListener = jest.fn();
let updatedListener: ((purchase: unknown) => void) | null = null;
let errorListener: ((error: unknown) => void) | null = null;

jest.mock("expo-iap", () => ({
  initConnection: () => mockInitConnection(),
  fetchProducts: (input: unknown) => mockFetchProducts(input),
  requestPurchase: (input: unknown) => mockRequestPurchase(input),
  getAvailablePurchases: (input?: unknown) => mockGetAvailablePurchases(input),
  getPendingTransactionsIOS: () => mockGetPendingTransactionsIOS(),
  showManageSubscriptionsIOS: () => mockShowManageSubscriptionsIOS(),
  syncIOS: () => mockSyncIOS(),
  finishTransaction: (input: unknown) => mockFinishTransaction(input),
  isUserCancelledError: (error: unknown) => mockIsUserCancelledError(error),
  purchaseUpdatedListener: (cb: (purchase: unknown) => void, options?: unknown) => {
    mockPurchaseUpdatedListener(cb, options);
    updatedListener = cb;
    return { remove: jest.fn() };
  },
  purchaseErrorListener: (cb: (error: unknown) => void) => {
    errorListener = cb;
    return { remove: jest.fn() };
  },
}));

jest.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: {
    currentState: "active",
    addEventListener: (_event: string, cb: (state: AppStateStatus) => void) => {
      appStateChangeListener = cb;
      return { remove: mockAppStateRemove };
    },
  },
}));

const VALID_UUID = "550e8400-e29b-41d4-a716-446655440000";
const FUTURE_EXPIRY = "2099-01-01T00:00:00.000Z";
const SAMPLE_JWS = "eyJhbGciOiJFUzI1NiJ9.secret-payload.signature";
const sendToWebView = jest.fn();

const sendBilling = (payload: unknown, sourceUrl = "https://www.recipio.kr/membership") =>
  billingHandler.handle(
    { type: "BILLING_REQUEST", payload },
    { sourceUrl, webViewRef: { current: null }, captureTargetRef: { current: null }, sendToWebView }
  );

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
      checkoutId: 101,
      productId: "pro_annual",
      type: "subs",
      accountId: VALID_UUID,
      expiresAt: FUTURE_EXPIRY,
      ...intentOverrides,
    },
  });

const flushMicrotasks = async (): Promise<void> => {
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

const makeIOSPurchase = (overrides: Record<string, unknown> = {}) => ({
  id: "2000000123456789",
  transactionId: "2000000123456789",
  productId: "pro_annual",
  purchaseState: "purchased",
  purchaseToken: SAMPLE_JWS,
  appAccountToken: VALID_UUID,
  quantity: 1,
  isAutoRenewing: true,
  store: "apple",
  storeId: "apple",
  transactionDate: 1700000000000,
  ...overrides,
});

beforeEach(() => {
  jest.resetAllMocks();
  jest.useRealTimers();
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
  appStateChangeListener = null;
  updatedListener = null;
  errorListener = null;
  mockInitConnection.mockResolvedValue(true);
  mockGetAvailablePurchases.mockResolvedValue([]);
  mockGetPendingTransactionsIOS.mockResolvedValue([]);
  mockShowManageSubscriptionsIOS.mockResolvedValue([]);
  mockSyncIOS.mockResolvedValue(true);
  mockFinishTransaction.mockResolvedValue(undefined);
  mockIsUserCancelledError.mockReturnValue(false);
  mockCookieClear.mockResolvedValue(undefined);
  mockCookieBackup.mockResolvedValue(undefined);
  iosBillingService.resetForTests();
  resetAuthStateHandlerForTests();
});

test("T-04: fetchStoreProducts가 상품 식별자(appleProductId)로 subs와 in-app을 분리 조회하고 가격을 매핑한다", async () => {
  mockFetchProducts.mockImplementation(async ({ type }: { type: string }) =>
    type === "subs"
      ? [{ id: "pro_annual", displayPrice: "₩29,000", currency: "KRW", price: 29000 }]
      : [{ id: "lifetime", displayPrice: "₩59,000", currency: "KRW", price: 59000 }]
  );

  await sendBilling({
    v: 1,
    requestId: "req-products",
    sessionId: "sess-1",
    action: "PRODUCTS",
    products: [
      { productId: "pro_annual", type: "subs", basePlanId: "annual" },
      { productId: "plus_monthly", type: "subs" },
      { productId: "lifetime", type: "in-app" },
    ],
  });

  expect(mockFetchProducts).toHaveBeenNthCalledWith(1, {
    skus: ["pro_annual", "plus_monthly"],
    type: "subs",
  });
  expect(mockFetchProducts).toHaveBeenNthCalledWith(2, { skus: ["lifetime"], type: "in-app" });
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-products",
    sessionId: "sess-1",
    action: "PRODUCTS",
    ok: true,
    data: {
      products: [
        {
          productId: "pro_annual",
          type: "subs",
          basePlanId: "annual",
          status: "available",
          displayPrice: "₩29,000",
          currency: "KRW",
          priceAmount: 29000,
        },
        { productId: "plus_monthly", type: "subs", status: "unavailable" },
        {
          productId: "lifetime",
          type: "in-app",
          status: "available",
          displayPrice: "₩59,000",
          currency: "KRW",
          priceAmount: 59000,
        },
      ],
    },
  });
});

test("T-06: subs 결제 시 계정 토큰(appAccountToken)과 수동 완료 옵션을 전달하고 JWS 대신 숫자 거래 ID(transactionId)를 1회 확정한다", async () => {
  await sendBilling({ v: 1, requestId: "req-conn", sessionId: "sess-1", action: "CONNECT" });
  sendToWebView.mockClear();

  const purchaseObj = makeIOSPurchase();
  mockRequestPurchase.mockResolvedValue(purchaseObj);
  await sendPurchase("req-sub", { accountId: `  ${VALID_UUID}  ` });
  updatedListener?.(purchaseObj);

  expect(mockRequestPurchase).toHaveBeenCalledWith({
    type: "subs",
    request: {
      apple: {
        sku: "pro_annual",
        appAccountToken: VALID_UUID,
        andDangerouslyFinishTransactionAutomatically: false,
      },
    },
  });
  expect(sendToWebView).toHaveBeenCalledTimes(1);
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-sub",
    sessionId: "sess-1",
    action: "PURCHASE",
    ok: true,
    data: {
      outcome: "PURCHASED",
      receipts: [
        expect.objectContaining({
          platform: "APPLE",
          productId: "pro_annual",
          proof: "2000000123456789",
          state: "PURCHASED",
          checkoutId: 101,
          obfuscatedAccountId: VALID_UUID,
        }),
      ],
    },
  });
  expect(mockFinishTransaction).not.toHaveBeenCalled();
});

test("T-07: in-app 평생 이용권 결제 시 상품 식별자(appleProductId)와 계정 토큰(appAccountToken)으로 requestPurchase를 호출한다", async () => {
  mockRequestPurchase.mockReturnValue(new Promise(() => undefined));
  const purchaseTask = sendPurchase("req-lifetime", {
    checkoutId: 202,
    productId: "lifetime",
    type: "in-app",
  });

  await flushMicrotasks();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  updatedListener?.(makeIOSPurchase({ productId: "lifetime", transactionId: "2000000987654321" }));
  await purchaseTask;

  expect(mockRequestPurchase).toHaveBeenCalledWith({
    type: "in-app",
    request: {
      apple: {
        sku: "lifetime",
        appAccountToken: VALID_UUID,
        andDangerouslyFinishTransactionAutomatically: false,
      },
    },
  });
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-lifetime",
      ok: true,
      data: {
        outcome: "PURCHASED",
        receipts: [
          expect.objectContaining({
            platform: "APPLE",
            productId: "lifetime",
            proof: "2000000987654321",
          }),
        ],
      },
    })
  );
});

test("T-08: FINISH 호출 시 원본 PurchaseIOS 객체로 거래 완료(finishTransaction)를 await하고 이후 URL 재전송을 중단한다", async () => {
  await sendBilling({ v: 1, requestId: "req-conn", sessionId: "sess-1", action: "CONNECT" });
  const originalPurchase = makeIOSPurchase({ transactionId: "2000000555000111" });
  mockRequestPurchase.mockReturnValue(new Promise(() => undefined));

  const purchaseTask = sendPurchase("req-buy", { checkoutId: 303 });
  await flushMicrotasks();
  updatedListener?.(originalPurchase);
  await purchaseTask;

  const { deliveryId } = (
    sendToWebView.mock.calls.at(-1)?.[1] as { data: { receipts: { deliveryId: string }[] } }
  ).data.receipts[0];
  sendToWebView.mockClear();

  const finishDeferred = createDeferred<void>();
  mockFinishTransaction.mockReturnValue(finishDeferred.promise);
  const finishTask = sendBilling({
    v: 1,
    requestId: "req-finish",
    sessionId: "sess-1",
    action: "FINISH",
    deliveryId,
  });

  await flushMicrotasks();
  expect(sendToWebView).not.toHaveBeenCalled();
  expect(mockFinishTransaction).toHaveBeenCalledTimes(1);
  expect(mockFinishTransaction.mock.calls[0][0].isConsumable).toBe(false);
  expect(mockFinishTransaction.mock.calls[0][0].purchase).toBe(originalPurchase);

  finishDeferred.resolve();
  await finishTask;
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-finish",
    sessionId: "sess-1",
    action: "FINISH",
    ok: true,
    data: { deliveryId, finished: true },
  });

  sendToWebView.mockClear();
  iosBillingService.onWebViewUrlChange("https://www.recipio.kr/settings");
  expect(sendToWebView).not.toHaveBeenCalled();

  await sendBilling({
    v: 1,
    requestId: "req-finish-again",
    sessionId: "sess-1",
    action: "FINISH",
    deliveryId,
  });
  expect(mockFinishTransaction).toHaveBeenCalledTimes(1);
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-finish-again",
    sessionId: "sess-1",
    action: "FINISH",
    ok: true,
    data: { deliveryId, finished: false },
  });
});

test("T-09: UUID가 아닌 계정 토큰(appAccountToken), 만료된 결제, 비숫자·빈 거래 ID(transactionId)는 실패하고 거래 완료(finishTransaction)를 호출하지 않는다", async () => {
  const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);

  await sendPurchase("req-bad-uuid", { accountId: "not-a-uuid" });
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-bad-uuid",
      ok: false,
      error: expect.objectContaining({ code: "INVALID_REQUEST" }),
    })
  );

  await sendPurchase("req-expired", { expiresAt: "2020-01-01T00:00:00.000Z" });
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-expired",
      ok: false,
      error: expect.objectContaining({ code: "EXPIRED_CHECKOUT" }),
    })
  );

  for (const invalidTxId of [SAMPLE_JWS, ""]) {
    mockRequestPurchase.mockReturnValue(new Promise(() => undefined));
    const task = sendPurchase(`req-invalid-${invalidTxId.length}`);
    await flushMicrotasks();
    updatedListener?.(makeIOSPurchase({ transactionId: invalidTxId }));
    await task;
    expect(sendToWebView).toHaveBeenLastCalledWith(
      "BILLING_RESULT",
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: "PURCHASE_FAILED" }),
      })
    );
  }

  expect(mockFinishTransaction).not.toHaveBeenCalled();
  expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("eyJhbGci");
  warnSpy.mockRestore();
});

test("T-10: 사용자가 결제를 취소(user-cancelled)하면 CANCELLED를 반환하고 거래 완료(finishTransaction)를 호출하지 않는다", async () => {
  mockIsUserCancelledError.mockReturnValue(true);
  mockRequestPurchase.mockReturnValue(new Promise(() => undefined));

  const task = sendPurchase("req-cancel");
  await flushMicrotasks();
  errorListener?.({ code: "user-cancelled", message: "cancelled" });
  await task;

  expect(sendToWebView).toHaveBeenCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-cancel",
    sessionId: "sess-1",
    action: "PURCHASE",
    ok: true,
    data: { outcome: "CANCELLED", receipts: [] },
  });
  expect(mockFinishTransaction).not.toHaveBeenCalled();
});

test("T-11: Ask to Buy(deferred-payment) 응답 시 승인 대기(PENDING)를 반환하고 거래 완료(finishTransaction)를 호출하지 않는다", async () => {
  mockRequestPurchase.mockReturnValue(new Promise(() => undefined));

  const task = sendPurchase("req-deferred");
  await flushMicrotasks();
  errorListener?.({ code: "deferred-payment", message: "Ask to Buy" });
  await task;

  expect(sendToWebView).toHaveBeenCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-deferred",
    sessionId: "sess-1",
    action: "PURCHASE",
    ok: true,
    data: { outcome: "PENDING", receipts: [] },
  });
  expect(mockFinishTransaction).not.toHaveBeenCalled();
});

test("T-12: 거래 완료(finishTransaction)가 실패하면 rejection을 삼키지 않고 실패 응답을 반환하며 재시도용 상태를 유지한다", async () => {
  const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  mockRequestPurchase.mockResolvedValue([makeIOSPurchase({ transactionId: "2000000444000222" })]);
  await sendPurchase("req-buy");

  const { deliveryId } = (
    sendToWebView.mock.calls[0][1] as { data: { receipts: { deliveryId: string }[] } }
  ).data.receipts[0];
  sendToWebView.mockClear();

  mockFinishTransaction.mockRejectedValueOnce({
    code: "service-unavailable",
    message: `failed for ${SAMPLE_JWS}`,
  });
  await sendBilling({
    v: 1,
    requestId: "req-finish-fail",
    sessionId: "sess-1",
    action: "FINISH",
    deliveryId,
  });

  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-finish-fail",
      action: "FINISH",
      ok: false,
      error: expect.objectContaining({ code: "STORE_UNAVAILABLE" }),
    })
  );
  expect(warnSpy).toHaveBeenCalledWith(
    "[IOSBilling] finishTransaction failed",
    "service-unavailable"
  );
  expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(SAMPLE_JWS);

  mockFinishTransaction.mockResolvedValueOnce(undefined);
  await sendBilling({
    v: 1,
    requestId: "req-finish-retry",
    sessionId: "sess-1",
    action: "FINISH",
    deliveryId,
  });
  expect(sendToWebView).toHaveBeenLastCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-finish-retry",
    sessionId: "sess-1",
    action: "FINISH",
    ok: true,
    data: { deliveryId, finished: true },
  });
  warnSpy.mockRestore();
});

test("T-13: initConnection 완료 전 중복 PURCHASE는 PURCHASE_IN_PROGRESS로 거절하고 구 시도 지연 reject는 무시한다", async () => {
  const connectDeferred = createDeferred<boolean>();
  const firstRequest = createDeferred<unknown>();
  const secondRequest = createDeferred<unknown>();
  mockInitConnection.mockReturnValue(connectDeferred.promise);
  mockRequestPurchase
    .mockReturnValueOnce(firstRequest.promise)
    .mockReturnValueOnce(secondRequest.promise);

  const firstTask = sendPurchase("req-first");
  await sendPurchase("req-second");
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-second",
      ok: false,
      error: expect.objectContaining({ code: "PURCHASE_IN_PROGRESS" }),
    })
  );

  connectDeferred.resolve(true);
  await flushMicrotasks();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  updatedListener?.(makeIOSPurchase({ transactionId: "2000000111222333" }));
  await firstTask;

  const thirdTask = sendPurchase("req-third");
  await flushMicrotasks();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(2);

  firstRequest.reject({ code: "service-disconnected" });
  await flushMicrotasks();
  expect(sendToWebView.mock.calls.some(([, payload]) => payload.requestId === "req-third")).toBe(
    false
  );

  updatedListener?.(makeIOSPurchase({ transactionId: "2000000111222444" }));
  await thirdTask;
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({ requestId: "req-third", ok: true })
  );
});

test("T-14: 연결 해제 오류 시 연결 상태를 초기화하고 fetchProducts·getAvailablePurchases를 1회 재연결 후 재시도한다", async () => {
  mockFetchProducts
    .mockRejectedValueOnce({ code: "service-disconnected" })
    .mockResolvedValueOnce([
      { id: "pro_annual", displayPrice: "₩29,000", currency: "KRW", price: 29000 },
    ]);

  await sendBilling({
    v: 1,
    requestId: "req-products-retry",
    sessionId: "sess-1",
    action: "PRODUCTS",
    products: [{ productId: "pro_annual", type: "subs" }],
  });
  expect(mockInitConnection).toHaveBeenCalledTimes(2);
  expect(mockFetchProducts).toHaveBeenCalledTimes(2);
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({ requestId: "req-products-retry", ok: true })
  );

  mockGetAvailablePurchases
    .mockRejectedValueOnce({ code: "not-prepared" })
    .mockResolvedValueOnce([makeIOSPurchase({ transactionId: "2000000777888999" })]);

  await sendBilling({ v: 1, requestId: "req-restore-retry", sessionId: "sess-1", action: "RESTORE" });
  expect(mockInitConnection).toHaveBeenCalledTimes(3);
  expect(mockGetAvailablePurchases).toHaveBeenCalledTimes(2);
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-restore-retry",
      ok: true,
      data: { receipts: [expect.objectContaining({ proof: "2000000777888999" })] },
    })
  );
});

test("T-15: 세션 전환 시 잠금 해제 및 BILLING_DELIVERY 라우팅, 310초 타임아웃, 로그아웃 resetAccountState를 처리한다", async () => {
  const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  await sendBilling({ v: 1, requestId: "req-c1", sessionId: "sess-1", action: "CONNECT" });
  mockRequestPurchase.mockReturnValue(new Promise(() => undefined));

  const sessionOnePurchase = sendPurchase("req-p1", {}, "sess-1");
  await flushMicrotasks();
  await sendBilling({ v: 1, requestId: "req-c2", sessionId: "sess-2", action: "CONNECT" });
  await sessionOnePurchase;
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({ requestId: "req-p1", sessionId: "sess-1", ok: false })
  );

  sendToWebView.mockClear();
  updatedListener?.(makeIOSPurchase({ transactionId: "2000000333111222" }));
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_DELIVERY", {
    v: 1,
    sessionId: "sess-2",
    receipts: [expect.objectContaining({ platform: "APPLE", proof: "2000000333111222" })],
  });

  const mismatchPurchase = sendPurchase("req-p-old", {}, "sess-old");
  await flushMicrotasks();
  sendToWebView.mockClear();
  updatedListener?.(makeIOSPurchase({ transactionId: "2000000333111333" }));
  await mismatchPurchase;
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({ requestId: "req-p-old", ok: false })
  );
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_DELIVERY", {
    v: 1,
    sessionId: "sess-2",
    receipts: [expect.objectContaining({ proof: "2000000333111333" })],
  });

  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-10T00:00:00.000Z"));
  const timeoutPurchase = sendPurchase("req-timeout", {}, "sess-2");
  await flushMicrotasks();
  jest.advanceTimersByTime(310_000);
  await timeoutPurchase;
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-timeout",
      ok: false,
      error: expect.objectContaining({ code: "STORE_UNAVAILABLE" }),
    })
  );
  jest.useRealTimers();

  const logoutPurchase = sendPurchase("req-logout", {}, "sess-2");
  await flushMicrotasks();
  await authStateHandler.handle({ type: "AUTH_STATE_CHANGED", payload: { event: "logout" } });
  await logoutPurchase;
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-logout",
      ok: false,
      error: expect.objectContaining({ code: "PURCHASE_FAILED" }),
    })
  );
  sendToWebView.mockClear();
  iosBillingService.onWebViewUrlChange("https://www.recipio.kr/membership");
  expect(sendToWebView).not.toHaveBeenCalled();
  warnSpy.mockRestore();
});

test("T-16: CONNECT와 foreground 복귀 시 미완료 거래(getPendingTransactionsIOS)를 중복 없이 BILLING_DELIVERY로 전송한다", async () => {
  const Harness = () => {
    useBillingLifecycle("https://www.recipio.kr/membership");
    return null;
  };
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(Harness));
  });

  expect(mockPurchaseUpdatedListener).toHaveBeenCalledWith(expect.any(Function), {
    dedupeTransactionIOS: false,
  });

  mockGetPendingTransactionsIOS.mockResolvedValueOnce([
    makeIOSPurchase({ transactionId: "2000000666000111" }),
    makeIOSPurchase({ transactionId: SAMPLE_JWS }),
  ]);
  await sendBilling({ v: 1, requestId: "req-conn", sessionId: "sess-1", action: "CONNECT" });

  expect(sendToWebView.mock.calls[0]).toEqual([
    "BILLING_RESULT",
    {
      v: 1,
      requestId: "req-conn",
      sessionId: "sess-1",
      action: "CONNECT",
      ok: true,
      data: { platform: "APPLE", connected: true },
    },
  ]);
  expect(sendToWebView.mock.calls[1]).toEqual([
    "BILLING_DELIVERY",
    {
      v: 1,
      sessionId: "sess-1",
      receipts: [expect.objectContaining({ platform: "APPLE", proof: "2000000666000111" })],
    },
  ]);

  sendToWebView.mockClear();
  const pendingDeferred = createDeferred<unknown[]>();
  mockGetPendingTransactionsIOS.mockReturnValueOnce(pendingDeferred.promise);

  appStateChangeListener?.("background");
  appStateChangeListener?.("active");
  const overlapped = iosBillingService.refreshPendingDeliveries();
  await flushMicrotasks();
  expect(mockGetPendingTransactionsIOS).toHaveBeenCalledTimes(2);

  pendingDeferred.resolve([makeIOSPurchase({ transactionId: "2000000666000222" })]);
  await overlapped;
  expect(sendToWebView).toHaveBeenCalledTimes(1);
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_DELIVERY", {
    v: 1,
    sessionId: "sess-1",
    receipts: [
      expect.objectContaining({ proof: "2000000666000111" }),
      expect.objectContaining({ proof: "2000000666000222" }),
    ],
  });

  await act(async () => {
    tree.unmount();
  });
});

test("T-17: 구매 복원(RESTORE)은 syncIOS 후 활성 거래를 반환하고 이미 완료된 거래는 URL 재전송 버퍼에 적재하지 않는다", async () => {
  await sendBilling({ v: 1, requestId: "req-conn", sessionId: "sess-1", action: "CONNECT" });
  sendToWebView.mockClear();

  const callOrder: string[] = [];
  const completedPurchase = makeIOSPurchase({ transactionId: "2000000900000001" });
  const pendingPurchase = makeIOSPurchase({
    productId: "lifetime",
    transactionId: "2000000900000002",
  });

  mockSyncIOS.mockImplementation(async () => {
    callOrder.push("syncIOS");
    return true;
  });
  mockGetPendingTransactionsIOS.mockImplementation(async () => {
    callOrder.push("getPendingTransactionsIOS");
    return [pendingPurchase];
  });
  mockGetAvailablePurchases.mockImplementation(async () => {
    callOrder.push("getAvailablePurchases");
    return [completedPurchase, pendingPurchase];
  });

  await sendBilling({ v: 1, requestId: "req-restore", sessionId: "sess-1", action: "RESTORE" });
  expect(callOrder).toEqual(["syncIOS", "getPendingTransactionsIOS", "getAvailablePurchases"]);
  expect(mockGetAvailablePurchases).toHaveBeenCalledWith({
    alsoPublishToEventListenerIOS: false,
    onlyIncludeActiveItemsIOS: true,
  });

  const restoreResult = sendToWebView.mock.calls[0][1] as {
    ok: boolean;
    data: { receipts: { deliveryId: string; proof: string }[] };
  };
  expect(restoreResult.data.receipts.map((item) => item.proof)).toEqual([
    "2000000900000001",
    "2000000900000002",
  ]);

  sendToWebView.mockClear();
  iosBillingService.onWebViewUrlChange("https://www.recipio.kr/membership");
  expect(sendToWebView).toHaveBeenCalledTimes(1);
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_DELIVERY", {
    v: 1,
    sessionId: "sess-1",
    receipts: [expect.objectContaining({ proof: "2000000900000002" })],
  });

  await sendBilling({
    v: 1,
    requestId: "req-finish-restored",
    sessionId: "sess-1",
    action: "FINISH",
    deliveryId: restoreResult.data.receipts[1].deliveryId,
  });
  expect(mockFinishTransaction).toHaveBeenCalledWith({
    purchase: pendingPurchase,
    isConsumable: false,
  });

  mockIsUserCancelledError.mockReturnValueOnce(true);
  mockSyncIOS.mockRejectedValueOnce({ code: "user-cancelled" });
  await sendBilling({ v: 1, requestId: "req-restore-cancel", sessionId: "sess-1", action: "RESTORE" });
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-restore-cancel",
      ok: false,
      error: expect.objectContaining({ code: "PURCHASE_FAILED" }),
    })
  );
});

test("지원하지 않는 플랫폼에서는 UNSUPPORTED_PLATFORM을 반환하고 iosBillingService 라이프사이클은 동작하지 않는다", async () => {
  Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
  iosBillingService.start()();
  await iosBillingService.refreshPendingDeliveries();
  await sendBilling({ v: 1, requestId: "req-web", sessionId: "sess-1", action: "CONNECT" });

  expect(mockPurchaseUpdatedListener).not.toHaveBeenCalled();
  expect(mockInitConnection).not.toHaveBeenCalled();
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-web",
      ok: false,
      error: expect.objectContaining({ code: "UNSUPPORTED_PLATFORM" }),
    })
  );
});

test("T-18: 연간에서 월간으로 다운그레이드 시 기존 활성 구독의 autoRenewPreference가 일치하면 즉시 PURCHASED로 확정한다", async () => {
  await sendBilling({ v: 1, requestId: "req-conn", sessionId: "sess-1", action: "CONNECT" });
  sendToWebView.mockClear();

  const downgradedAnnual = makeIOSPurchase({
    productId: "kr.recipio.app.pro.annual",
    transactionId: "2000000123456001",
    renewalInfoIOS: {
      willAutoRenew: true,
      autoRenewPreference: "kr.recipio.app.plus.monthly",
    },
  });
  mockRequestPurchase.mockResolvedValueOnce(downgradedAnnual);

  await sendPurchase("req-downgrade-direct", {
    checkoutId: 401,
    productId: "kr.recipio.app.plus.monthly",
    replaceProductId: "kr.recipio.app.pro.annual",
  });

  expect(mockGetAvailablePurchases).not.toHaveBeenCalled();
  expect(sendToWebView).toHaveBeenCalledTimes(1);
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-downgrade-direct",
    sessionId: "sess-1",
    action: "PURCHASE",
    ok: true,
    data: {
      outcome: "PURCHASED",
      receipts: [
        expect.objectContaining({
          platform: "APPLE",
          productId: "kr.recipio.app.pro.annual",
          proof: "2000000123456001",
          state: "PURCHASED",
          checkoutId: 401,
        }),
      ],
    },
  });

  sendToWebView.mockClear();
  mockRequestPurchase.mockReturnValueOnce(new Promise(() => undefined));
  const listenerTask = sendPurchase("req-downgrade-listener", {
    checkoutId: 402,
    productId: "kr.recipio.app.plus.monthly",
  });
  await flushMicrotasks();
  updatedListener?.(
    makeIOSPurchase({
      productId: "kr.recipio.app.pro.annual",
      transactionId: "2000000123456002",
      renewalInfoIOS: {
        willAutoRenew: true,
        pendingUpgradeProductId: "kr.recipio.app.plus.monthly",
      },
    })
  );
  await listenerTask;

  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-downgrade-listener",
      ok: true,
      data: {
        outcome: "PURCHASED",
        receipts: [
          expect.objectContaining({
            productId: "kr.recipio.app.pro.annual",
            proof: "2000000123456002",
            checkoutId: 402,
          }),
        ],
      },
    })
  );
});

test("T-19: 다운그레이드 시 requestPurchase가 빈 값이거나 renewalInfoIOS 없이 반환되면 getAvailablePurchases 폴백으로 확정하고 일치 예약이 없으면 오매칭하지 않는다", async () => {
  await sendBilling({ v: 1, requestId: "req-conn", sessionId: "sess-1", action: "CONNECT" });
  sendToWebView.mockClear();

  mockRequestPurchase.mockResolvedValueOnce([]);
  mockGetAvailablePurchases.mockResolvedValueOnce([
    makeIOSPurchase({
      productId: "kr.recipio.app.pro.annual",
      transactionId: "2000000123456010",
      renewalInfoIOS: {
        willAutoRenew: true,
        autoRenewPreference: "kr.recipio.app.plus.monthly",
      },
    }),
  ]);

  await sendPurchase("req-downgrade-available", {
    checkoutId: 410,
    productId: "kr.recipio.app.plus.monthly",
  });

  expect(mockGetAvailablePurchases).toHaveBeenCalledWith({
    alsoPublishToEventListenerIOS: false,
    onlyIncludeActiveItemsIOS: true,
  });
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-downgrade-available",
      ok: true,
      data: {
        outcome: "PURCHASED",
        receipts: [
          expect.objectContaining({
            productId: "kr.recipio.app.pro.annual",
            proof: "2000000123456010",
            checkoutId: 410,
          }),
        ],
      },
    })
  );

  sendToWebView.mockClear();
  mockRequestPurchase.mockResolvedValueOnce(
    makeIOSPurchase({
      productId: "kr.recipio.app.pro.annual",
      transactionId: "2000000123456011",
    })
  );
  mockGetAvailablePurchases.mockResolvedValueOnce([
    makeIOSPurchase({
      productId: "kr.recipio.app.pro.annual",
      transactionId: "2000000123456011",
    }),
  ]);

  await sendPurchase("req-downgrade-no-renewal-info", {
    checkoutId: 411,
    productId: "kr.recipio.app.plus.monthly",
  });

  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-downgrade-no-renewal-info",
      ok: true,
      data: {
        outcome: "PURCHASED",
        receipts: [
          expect.objectContaining({
            productId: "kr.recipio.app.pro.annual",
            proof: "2000000123456011",
            checkoutId: 411,
          }),
        ],
      },
    })
  );

  sendToWebView.mockClear();
  mockRequestPurchase.mockResolvedValueOnce([]);
  mockGetAvailablePurchases.mockResolvedValueOnce([
    makeIOSPurchase({
      productId: "kr.recipio.app.pro.annual",
      transactionId: "2000000123456012",
      renewalInfoIOS: {
        willAutoRenew: true,
        autoRenewPreference: "kr.recipio.app.pro.annual",
      },
    }),
  ]);

  const waitingPurchase = sendPurchase("req-no-false-match", {
    checkoutId: 412,
    productId: "kr.recipio.app.plus.monthly",
  });
  await flushMicrotasks();
  expect(sendToWebView).not.toHaveBeenCalled();

  updatedListener?.(
    makeIOSPurchase({
      productId: "kr.recipio.app.plus.monthly",
      transactionId: "2000000123456013",
    })
  );
  await waitingPurchase;
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-no-false-match",
      ok: true,
      data: {
        outcome: "PURCHASED",
        receipts: [
          expect.objectContaining({
            productId: "kr.recipio.app.plus.monthly",
            proof: "2000000123456013",
            checkoutId: 412,
          }),
        ],
      },
    })
  );
});

test("T-20: openManageSubscriptions는 이미 FINISH된 구독 변경도 bufferForDelivery 없이 즉시 BILLING_DELIVERY로 전달하고 빈 응답·실패·비iOS를 안전 처리한다", async () => {
  const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  await sendBilling({ v: 1, requestId: "req-conn", sessionId: "sess-1", action: "CONNECT" });

  const activeSub = makeIOSPurchase({
    productId: "kr.recipio.app.pro.annual",
    transactionId: "2000000555999001",
    isAutoRenewing: true,
  });
  mockRequestPurchase.mockResolvedValueOnce(activeSub);
  await sendPurchase("req-buy-before-manage", {
    checkoutId: 501,
    productId: "kr.recipio.app.pro.annual",
  });
  const { deliveryId } = (
    sendToWebView.mock.calls.at(-1)?.[1] as { data: { receipts: { deliveryId: string }[] } }
  ).data.receipts[0];
  await sendBilling({
    v: 1,
    requestId: "req-finish-before-manage",
    sessionId: "sess-1",
    action: "FINISH",
    deliveryId,
  });
  sendToWebView.mockClear();

  const updatedSub = makeIOSPurchase({
    productId: "kr.recipio.app.pro.annual",
    transactionId: "2000000555999001",
    isAutoRenewing: false,
  });
  mockShowManageSubscriptionsIOS.mockResolvedValueOnce([updatedSub, updatedSub]);

  const opened = await iosBillingService.openManageSubscriptions();
  expect(opened).toBe(true);
  expect(mockGetAvailablePurchases).not.toHaveBeenCalled();
  expect(sendToWebView).toHaveBeenCalledTimes(1);
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_DELIVERY", {
    v: 1,
    sessionId: "sess-1",
    receipts: [
      expect.objectContaining({
        platform: "APPLE",
        productId: "kr.recipio.app.pro.annual",
        proof: "2000000555999001",
        state: "PURCHASED",
        obfuscatedAccountId: VALID_UUID,
      }),
    ],
  });

  sendToWebView.mockClear();
  iosBillingService.onWebViewUrlChange("https://www.recipio.kr/settings");
  expect(sendToWebView).not.toHaveBeenCalled();

  mockShowManageSubscriptionsIOS.mockResolvedValueOnce([]);
  mockGetAvailablePurchases.mockResolvedValueOnce([
    makeIOSPurchase({
      productId: "kr.recipio.app.pro.annual",
      transactionId: "2000000555999002",
      appAccountToken: "",
    }),
    makeIOSPurchase({
      productId: "kr.recipio.app.pro.annual",
      transactionId: "2000000555999003",
      isAutoRenewing: false,
      expirationDateIOS: 1800000000000,
    }),
  ]);

  const openedEmpty = await iosBillingService.openManageSubscriptions();
  expect(openedEmpty).toBe(true);
  expect(sendToWebView).toHaveBeenCalledTimes(1);
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_DELIVERY", {
    v: 1,
    sessionId: "sess-1",
    receipts: [
      expect.objectContaining({
        productId: "kr.recipio.app.pro.annual",
        proof: "2000000555999003",
        obfuscatedAccountId: VALID_UUID,
      }),
    ],
  });

  sendToWebView.mockClear();
  iosBillingService.onWebViewUrlChange("https://www.recipio.kr/membership");
  expect(sendToWebView).not.toHaveBeenCalled();

  mockShowManageSubscriptionsIOS.mockRejectedValueOnce({ code: "service-unavailable" });
  const failed = await iosBillingService.openManageSubscriptions();
  expect(failed).toBe(false);
  expect(warnSpy).toHaveBeenCalledWith(
    "[IOSBilling] showManageSubscriptions failed",
    "service-unavailable"
  );

  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  expect(await iosBillingService.openManageSubscriptions()).toBe(false);
  warnSpy.mockRestore();
});

test("T-16 (S6): 오프라인에서 온라인 복귀 시 iOS 미완료 거래를 재조회해 BILLING_DELIVERY로 전송한다", async () => {
  const Harness = ({ isOffline }: { isOffline: boolean }) => {
    useBillingLifecycle("https://www.recipio.kr/membership", isOffline);
    return null;
  };
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(Harness, { isOffline: false }));
  });

  await sendBilling({ v: 1, requestId: "req-conn-net", sessionId: "sess-net", action: "CONNECT" });
  mockGetPendingTransactionsIOS.mockClear();
  sendToWebView.mockClear();

  await act(async () => {
    tree.update(React.createElement(Harness, { isOffline: true }));
  });
  await flushMicrotasks();
  expect(mockGetPendingTransactionsIOS).not.toHaveBeenCalled();

  mockGetPendingTransactionsIOS.mockResolvedValueOnce([
    makeIOSPurchase({ transactionId: "2000000888000111" }),
  ]);
  await act(async () => {
    tree.update(React.createElement(Harness, { isOffline: false }));
  });
  await flushMicrotasks();

  expect(mockGetPendingTransactionsIOS).toHaveBeenCalledTimes(1);
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_DELIVERY", {
    v: 1,
    sessionId: "sess-net",
    receipts: [expect.objectContaining({ platform: "APPLE", proof: "2000000888000111" })],
  });

  await act(async () => {
    tree.unmount();
  });
});

test("T-17 (S6): 계정 전환 login 시 iOS 결제 상태를 초기화하고 동일 계정 재로그인·refresh에서는 유지한다", async () => {
  const logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);

  await authStateHandler.handle({
    type: "AUTH_STATE_CHANGED",
    payload: { event: "login", userId: "ios-user-a" },
  });
  await sendBilling({ v: 1, requestId: "req-conn-a", sessionId: "sess-a", action: "CONNECT" });

  iosBillingService.onWebViewUrlChange("https://appleid.apple.com/auth/authorize");
  updatedListener?.(makeIOSPurchase({ transactionId: "2000000777000001" }));
  updatedListener?.(makeIOSPurchase({ transactionId: "2000000777000002" }));
  iosBillingService.onWebViewUrlChange("https://www.recipio.kr/membership");
  const delivery = sendToWebView.mock.calls.find(([type]) => type === "BILLING_DELIVERY")![1];
  const finishedReceipt = delivery.receipts.find(
    (r: { proof: string }) => r.proof === "2000000777000002"
  );
  await sendBilling({
    v: 1,
    requestId: "req-fin-ios-a",
    sessionId: "sess-a",
    action: "FINISH",
    deliveryId: finishedReceipt.deliveryId,
  });

  mockRequestPurchase.mockReturnValue(new Promise(() => undefined));
  const activePurchaseTask = sendPurchase("req-ios-active", { checkoutId: 601 }, "sess-a");
  await flushMicrotasks();
  sendToWebView.mockClear();

  await authStateHandler.handle({
    type: "AUTH_STATE_CHANGED",
    payload: { event: "login", userId: "ios-user-a" },
  });
  await authStateHandler.handle({
    type: "AUTH_STATE_CHANGED",
    payload: { event: "refresh" },
  });
  await flushMicrotasks();
  expect(sendToWebView).not.toHaveBeenCalled();

  await authStateHandler.handle({
    type: "AUTH_STATE_CHANGED",
    payload: { event: "login", userId: "ios-user-b" },
  });
  await activePurchaseTask;
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-ios-active",
      ok: false,
      error: expect.objectContaining({ code: "PURCHASE_FAILED" }),
    })
  );

  sendToWebView.mockClear();
  iosBillingService.onWebViewUrlChange("https://www.recipio.kr/membership");
  expect(sendToWebView).not.toHaveBeenCalled();

  updatedListener?.(makeIOSPurchase({ transactionId: "2000000777000002" }));
  expect(sendToWebView).toHaveBeenCalledWith("BILLING_DELIVERY", {
    v: 1,
    sessionId: "sess-a",
    receipts: [expect.objectContaining({ proof: "2000000777000002" })],
  });

  const legacyTask = sendPurchase("req-ios-legacy-login", { checkoutId: 602 }, "sess-a");
  await flushMicrotasks();
  sendToWebView.mockClear();
  await authStateHandler.handle({
    type: "AUTH_STATE_CHANGED",
    payload: { event: "login" },
  });
  await legacyTask;
  expect(sendToWebView).toHaveBeenCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-ios-legacy-login",
      ok: false,
      error: expect.objectContaining({ code: "PURCHASE_FAILED" }),
    })
  );
  logSpy.mockRestore();
});

test("T-18 (S6): iOS finishTransaction이 예외·false 반환·연결 불가로 실패하면 성공으로 삼키지 않고 ok:false 오류를 웹으로 전파하며 재시도 가능 상태를 유지한다", async () => {
  const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  await sendBilling({ v: 1, requestId: "req-conn-fin", sessionId: "sess-fin", action: "CONNECT" });
  mockRequestPurchase.mockResolvedValueOnce(makeIOSPurchase({ transactionId: "2000000999000111" }));
  await sendPurchase("req-buy-fin", { checkoutId: 701 }, "sess-fin");

  const { deliveryId } = (
    sendToWebView.mock.calls.at(-1)?.[1] as { data: { receipts: { deliveryId: string }[] } }
  ).data.receipts[0];
  sendToWebView.mockClear();

  mockFinishTransaction.mockResolvedValueOnce(false);
  await sendBilling({
    v: 1,
    requestId: "req-finish-false",
    sessionId: "sess-fin",
    action: "FINISH",
    deliveryId,
  });
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-finish-false",
      action: "FINISH",
      ok: false,
      error: expect.objectContaining({ code: "STORE_UNAVAILABLE" }),
    })
  );

  mockFinishTransaction.mockRejectedValueOnce({ code: "service-disconnected" });
  await sendBilling({
    v: 1,
    requestId: "req-finish-disconnect",
    sessionId: "sess-fin",
    action: "FINISH",
    deliveryId,
  });
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-finish-disconnect",
      action: "FINISH",
      ok: false,
      error: expect.objectContaining({ code: "STORE_UNAVAILABLE" }),
    })
  );

  mockInitConnection.mockResolvedValueOnce(false);
  await sendBilling({
    v: 1,
    requestId: "req-finish-offline-store",
    sessionId: "sess-fin",
    action: "FINISH",
    deliveryId,
  });
  expect(sendToWebView).toHaveBeenLastCalledWith(
    "BILLING_RESULT",
    expect.objectContaining({
      requestId: "req-finish-offline-store",
      action: "FINISH",
      ok: false,
      error: expect.objectContaining({ code: "STORE_UNAVAILABLE" }),
    })
  );

  mockInitConnection.mockResolvedValueOnce(true);
  mockFinishTransaction.mockResolvedValueOnce(undefined);
  await sendBilling({
    v: 1,
    requestId: "req-finish-recovered",
    sessionId: "sess-fin",
    action: "FINISH",
    deliveryId,
  });
  expect(sendToWebView).toHaveBeenLastCalledWith("BILLING_RESULT", {
    v: 1,
    requestId: "req-finish-recovered",
    sessionId: "sess-fin",
    action: "FINISH",
    ok: true,
    data: { deliveryId, finished: true },
  });
  warnSpy.mockRestore();
});

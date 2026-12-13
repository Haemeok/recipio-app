import { Platform } from "react-native";
import {
  fetchProducts,
  finishTransaction,
  getAvailablePurchases,
  getPendingTransactionsIOS,
  initConnection,
  isUserCancelledError,
  purchaseErrorListener,
  purchaseUpdatedListener,
  requestPurchase,
  showManageSubscriptionsIOS,
  syncIOS,
  type Product,
  type ProductSubscription,
  type Purchase,
  type PurchaseIOS,
} from "expo-iap";

import type {
  BillingAction,
  BillingDeliveryPayload,
  BillingErrorCode,
  BillingProductQueryItem,
  BillingPurchaseIntent,
  BillingReceipt,
  BillingResultPayload,
  BillingStoreProduct,
  BridgeResponseType,
} from "@/shared/types";
import { isTrustedBillingOrigin } from "../model/trustedOrigin";

type SendToWebView = <T>(type: BridgeResponseType, payload: T) => void;

type ActivePurchaseAttempt = {
  requestId: string;
  sessionId: string;
  checkoutId: number;
  productId: string;
  type: BillingPurchaseIntent["type"];
  replaceProductId?: string;
  accountId: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: BillingResultPayload) => void;
};

type ToReceiptOptions = {
  checkoutId?: number;
  bufferForDelivery?: boolean;
};

type PendingDeliveryEntry = {
  receipt: BillingReceipt;
};

const PURCHASE_TIMEOUT_MS = 310_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_TRANSACTION_ID_PATTERN = /^[0-9]{1,64}$/;
const SAFE_ERROR_CODE_PATTERN = /^[a-z0-9-]{1,64}$/;
const PURCHASE_FAILED_MESSAGE = "App Store 결제를 완료하지 못했어요.";
const SESSION_CHANGED_MESSAGE =
  "결제 세션이 변경되었어요. 결제를 완료하셨다면 잠시 후 자동으로 확인돼요.";

const DISCONNECT_ERROR_CODES = new Set<string>([
  "service-disconnected",
  "connection-closed",
  "not-prepared",
  "billing-unavailable",
  "service-unavailable",
  "iap-not-available",
  "init-connection",
]);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const extractNumericTransactionId = (purchase: PurchaseIOS): string | null =>
  typeof purchase.transactionId === "string" &&
  NUMERIC_TRANSACTION_ID_PATTERN.test(purchase.transactionId)
    ? purchase.transactionId
    : null;

const extractErrorCode = (error: unknown): string | null => {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const raw = (error as { code?: unknown }).code;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed
    .replace(/^E_/i, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[\s_]+/g, "-")
    .toLowerCase();
  return SAFE_ERROR_CODE_PATTERN.test(normalized) ? normalized : null;
};

const isConnectionResetError = (error: unknown): boolean => {
  const code = extractErrorCode(error);
  return code !== null && DISCONNECT_ERROR_CODES.has(code);
};

const warnBillingError = (stage: string, error: unknown): void => {
  console.warn(`[IOSBilling] ${stage} failed`, extractErrorCode(error) ?? "unknown");
};

const toIOSPurchase = (purchase: Purchase): PurchaseIOS => purchase as PurchaseIOS;

const extractResolvedPurchases = (resolved: unknown): PurchaseIOS[] => {
  if (Array.isArray(resolved)) return resolved.map((entry) => toIOSPurchase(entry as Purchase));
  if (typeof resolved === "object" && resolved !== null) return [toIOSPurchase(resolved as Purchase)];
  return [];
};

const matchesActiveAttempt = (purchase: PurchaseIOS, attempt: ActivePurchaseAttempt): boolean => {
  if (purchase.productId === attempt.productId) return true;
  if (attempt.type !== "subs") return false;
  const renewalInfo = purchase.renewalInfoIOS;
  return (
    renewalInfo?.autoRenewPreference === attempt.productId ||
    renewalInfo?.pendingUpgradeProductId === attempt.productId
  );
};

const hasRenewalTarget = (purchase: PurchaseIOS): boolean =>
  isNonEmptyString(purchase.renewalInfoIOS?.autoRenewPreference) ||
  isNonEmptyString(purchase.renewalInfoIOS?.pendingUpgradeProductId);

const isLikelySubscription = (purchase: PurchaseIOS): boolean =>
  purchase.expirationDateIOS != null ||
  isNonEmptyString(purchase.subscriptionGroupIdIOS) ||
  purchase.renewalInfoIOS != null ||
  purchase.isAutoRenewing === true;

const makeErrorResult = (
  requestId: string,
  sessionId: string,
  action: BillingAction,
  code: BillingErrorCode,
  message: string
): BillingResultPayload => ({
  v: 1,
  requestId,
  sessionId,
  action,
  ok: false,
  error: { code, message },
});

const makePurchaseOutcome = (
  attempt: ActivePurchaseAttempt,
  outcome: "PURCHASED" | "PENDING" | "CANCELLED",
  receipts: BillingReceipt[]
): BillingResultPayload => ({
  v: 1,
  requestId: attempt.requestId,
  sessionId: attempt.sessionId,
  action: "PURCHASE",
  ok: true,
  data: { outcome, receipts },
});

const createIOSBillingService = () => {
  let isConnected = false;
  let hasConnectedSession = false;
  let connectPromise: Promise<boolean> | null = null;
  let pendingRefreshPromise: Promise<void> | null = null;
  let manageSubscriptionsPromise: Promise<boolean> | null = null;
  let accountStateGeneration = 0;
  let listenersStarted = false;
  let removeUpdatedListener: (() => void) | null = null;
  let removeErrorListener: (() => void) | null = null;
  let activeSessionId: string | null = null;
  let activeSender: SendToWebView | null = null;
  let lastKnownUrl: string | undefined = undefined;
  let activePurchase: ActivePurchaseAttempt | null = null;
  let deliverySequence = 0;

  const pendingDeliveriesById = new Map<string, PendingDeliveryEntry>();
  const pendingPurchasesByDeliveryId = new Map<string, PurchaseIOS>();
  const deliveryIdByProof = new Map<string, string>();
  const finishedProofs = new Set<string>();

  const nextDeliveryId = (): string => {
    deliverySequence += 1;
    return `ios-delivery-${Date.now()}-${deliverySequence}`;
  };

  const clearAccountCollections = (): void => {
    pendingDeliveriesById.clear();
    pendingPurchasesByDeliveryId.clear();
    deliveryIdByProof.clear();
    finishedProofs.clear();
  };

  const settleActivePurchase = (
    attempt: ActivePurchaseAttempt,
    result: BillingResultPayload
  ): boolean => {
    if (activePurchase !== attempt) return false;
    clearTimeout(attempt.timer);
    activePurchase = null;
    attempt.resolve(result);
    return true;
  };

  const failActivePurchase = (
    attempt: ActivePurchaseAttempt,
    code: BillingErrorCode,
    message: string
  ): boolean =>
    settleActivePurchase(
      attempt,
      makeErrorResult(attempt.requestId, attempt.sessionId, "PURCHASE", code, message)
    );

  const markDisconnectedIfNeeded = (error: unknown): boolean => {
    if (!isConnectionResetError(error)) return false;
    isConnected = false;
    return true;
  };

  const ensureConnected = (): Promise<boolean> => {
    if (Platform.OS !== "ios") return Promise.resolve(false);
    if (isConnected) return Promise.resolve(true);
    if (connectPromise) return connectPromise;

    const task = (async () => {
      try {
        isConnected = Boolean(await initConnection());
        return isConnected;
      } catch (error) {
        isConnected = false;
        warnBillingError("initConnection", error);
        return false;
      }
    })().finally(() => {
      if (connectPromise === task) connectPromise = null;
    });

    connectPromise = task;
    return task;
  };

  const runWithReconnect = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (!markDisconnectedIfNeeded(error) || !(await ensureConnected())) throw error;
      try {
        return await operation();
      } catch (retryError) {
        markDisconnectedIfNeeded(retryError);
        throw retryError;
      }
    }
  };

  const toReceipt = (
    purchase: PurchaseIOS,
    options?: ToReceiptOptions
  ): BillingReceipt | null => {
    const proof = extractNumericTransactionId(purchase);
    if (!proof || !isNonEmptyString(purchase.productId)) return null;
    if (purchase.purchaseState !== "purchased" && purchase.purchaseState !== "pending") return null;

    const bufferForDelivery = options?.bufferForDelivery ?? true;
    const deliveryId = deliveryIdByProof.get(proof) ?? nextDeliveryId();
    deliveryIdByProof.set(proof, deliveryId);

    const receipt: BillingReceipt = {
      deliveryId,
      platform: "APPLE",
      productId: purchase.productId,
      proof,
      state: purchase.purchaseState === "purchased" ? "PURCHASED" : "PENDING",
      ...(options?.checkoutId !== undefined ? { checkoutId: options.checkoutId } : {}),
      ...(isNonEmptyString(purchase.appAccountToken)
        ? { obfuscatedAccountId: purchase.appAccountToken }
        : {}),
    };

    if (bufferForDelivery && receipt.state === "PURCHASED" && !finishedProofs.has(proof)) {
      pendingDeliveriesById.set(deliveryId, { receipt });
      pendingPurchasesByDeliveryId.set(deliveryId, purchase);
    }

    return receipt;
  };

  const emitDelivery = (receipts: BillingReceipt[]): void => {
    if (receipts.length === 0 || !activeSender || !activeSessionId) return;
    if (lastKnownUrl !== undefined && !isTrustedBillingOrigin(lastKnownUrl)) return;
    const payload: BillingDeliveryPayload = { v: 1, sessionId: activeSessionId, receipts };
    activeSender("BILLING_DELIVERY", payload);
  };

  const onWebViewUrlChange = (url: string): void => {
    lastKnownUrl = url;
    if (!isTrustedBillingOrigin(url)) return;
    const pending: BillingReceipt[] = [];
    for (const { receipt } of pendingDeliveriesById.values()) {
      if (!finishedProofs.has(receipt.proof)) pending.push(receipt);
    }
    emitDelivery(pending);
  };

  const settleAttemptWithPurchase = (
    current: ActivePurchaseAttempt,
    purchase: PurchaseIOS
  ): void => {
    const receipt = toReceipt(purchase, { checkoutId: current.checkoutId });
    if (!receipt) {
      const reasonCode =
        extractNumericTransactionId(purchase) === null
          ? "invalid-transaction-id"
          : `purchase-state-${String(purchase.purchaseState)}`;
      warnBillingError("purchaseUpdated", { code: reasonCode });
      failActivePurchase(current, "PURCHASE_FAILED", PURCHASE_FAILED_MESSAGE);
      return;
    }
    if (activeSessionId !== null && current.sessionId !== activeSessionId) {
      failActivePurchase(current, "PURCHASE_FAILED", SESSION_CHANGED_MESSAGE);
      if (!finishedProofs.has(receipt.proof)) emitDelivery([receipt]);
      return;
    }
    settleActivePurchase(current, makePurchaseOutcome(current, receipt.state, [receipt]));
  };

  const handlePurchaseUpdated = (rawPurchase: Purchase): void => {
    const purchase = toIOSPurchase(rawPurchase);
    const current = activePurchase;

    if (current !== null && matchesActiveAttempt(purchase, current)) {
      settleAttemptWithPurchase(current, purchase);
      return;
    }

    const proof = extractNumericTransactionId(purchase);
    if (!proof || finishedProofs.has(proof)) return;
    const existingId = deliveryIdByProof.get(proof);
    const alreadyPending = existingId !== undefined && pendingDeliveriesById.has(existingId);
    const receipt = toReceipt(purchase);
    if (!receipt || alreadyPending) return;
    emitDelivery([receipt]);
  };

  const handlePurchaseError = (
    error: unknown,
    expectedAttempt?: ActivePurchaseAttempt
  ): void => {
    if (expectedAttempt && activePurchase !== expectedAttempt) return;
    markDisconnectedIfNeeded(error);
    const current = activePurchase;
    if (!current) return;

    if (isUserCancelledError(error)) {
      settleActivePurchase(current, makePurchaseOutcome(current, "CANCELLED", []));
      return;
    }
    if (extractErrorCode(error) === "deferred-payment") {
      settleActivePurchase(current, makePurchaseOutcome(current, "PENDING", []));
      return;
    }
    warnBillingError("purchase", error);
    failActivePurchase(current, "PURCHASE_FAILED", PURCHASE_FAILED_MESSAGE);
  };

  const start = (): (() => void) => {
    if (Platform.OS !== "ios" || listenersStarted) return () => undefined;
    listenersStarted = true;
    const updatedSub = purchaseUpdatedListener(handlePurchaseUpdated, {
      dedupeTransactionIOS: false,
    });
    const errorSub = purchaseErrorListener((error) => handlePurchaseError(error));
    removeUpdatedListener = () => updatedSub.remove();
    removeErrorListener = () => errorSub.remove();

    return () => {
      removeUpdatedListener?.();
      removeErrorListener?.();
      removeUpdatedListener = null;
      removeErrorListener = null;
      listenersStarted = false;
    };
  };

  const collectPendingTransactions = async (): Promise<BillingReceipt[]> => {
    const generation = accountStateGeneration;
    const deduped = new Map<string, BillingReceipt>();

    for (const { receipt } of pendingDeliveriesById.values()) {
      if (!finishedProofs.has(receipt.proof)) deduped.set(receipt.proof, receipt);
    }

    try {
      const pending = await runWithReconnect(() => getPendingTransactionsIOS());
      if (accountStateGeneration !== generation) return [];
      for (const raw of pending ?? []) {
        const purchase = toIOSPurchase(raw);
        if (purchase.purchaseState !== "purchased") continue;
        const proof = extractNumericTransactionId(purchase);
        if (!proof || finishedProofs.has(proof)) continue;
        const receipt = toReceipt(purchase);
        if (receipt && !deduped.has(receipt.proof)) deduped.set(receipt.proof, receipt);
      }
    } catch (error) {
      warnBillingError("collectPending", error);
      if (accountStateGeneration !== generation) return [];
    }

    return [...deduped.values()];
  };

  const refreshPendingDeliveries = (): Promise<void> => {
    if (Platform.OS !== "ios" || !hasConnectedSession || !activeSessionId || !activeSender) {
      return Promise.resolve();
    }
    if (pendingRefreshPromise) return pendingRefreshPromise;

    const targetSessionId = activeSessionId;
    const targetGeneration = accountStateGeneration;
    const isStale = () =>
      activeSessionId !== targetSessionId || accountStateGeneration !== targetGeneration;

    const task = (async () => {
      if (!(await ensureConnected()) || isStale()) return;
      const deliveries = await collectPendingTransactions();
      if (!isStale()) emitDelivery(deliveries);
    })().finally(() => {
      if (pendingRefreshPromise === task) pendingRefreshPromise = null;
    });

    pendingRefreshPromise = task;
    return task;
  };

  const connect = async (
    requestId: string,
    sessionId: string,
    sendToWebView: SendToWebView,
    sourceUrl?: string
  ): Promise<BillingResultPayload> => {
    const previousSessionId = activeSessionId;
    activeSessionId = sessionId;
    activeSender = sendToWebView;
    if (sourceUrl) lastKnownUrl = sourceUrl;
    if (previousSessionId !== sessionId) {
      hasConnectedSession = false;
      pendingRefreshPromise = null;
    }
    if (activePurchase && activePurchase.sessionId !== sessionId) {
      failActivePurchase(activePurchase, "PURCHASE_FAILED", SESSION_CHANGED_MESSAGE);
    }
    start();

    const targetGeneration = accountStateGeneration;
    const connected = await ensureConnected();
    if (activeSessionId === sessionId) hasConnectedSession = connected;

    const response: BillingResultPayload = {
      v: 1,
      requestId,
      sessionId,
      action: "CONNECT",
      ok: true,
      data: { platform: "APPLE", connected },
    };
    sendToWebView("BILLING_RESULT", response);

    if (connected && activeSessionId === sessionId && accountStateGeneration === targetGeneration) {
      await refreshPendingDeliveries();
    }
    return response;
  };

  const fetchStoreProducts = async (
    requestId: string,
    sessionId: string,
    items: BillingProductQueryItem[]
  ): Promise<BillingResultPayload> => {
    if (!(await ensureConnected())) {
      return makeErrorResult(
        requestId,
        sessionId,
        "PRODUCTS",
        "STORE_UNAVAILABLE",
        "App Store 결제 서비스에 연결할 수 없습니다."
      );
    }

    const subSkus = [
      ...new Set(items.filter((item) => item.type === "subs").map((item) => item.productId)),
    ];
    const inAppSkus = [
      ...new Set(items.filter((item) => item.type === "in-app").map((item) => item.productId)),
    ];

    try {
      const [subsRaw, inAppRaw] = await runWithReconnect(() =>
        Promise.all([
          subSkus.length > 0 ? fetchProducts({ skus: subSkus, type: "subs" }) : Promise.resolve([]),
          inAppSkus.length > 0
            ? fetchProducts({ skus: inAppSkus, type: "in-app" })
            : Promise.resolve([]),
        ])
      );
      const subsList = (subsRaw ?? []) as ProductSubscription[];
      const inAppList = (inAppRaw ?? []) as Product[];

      const products: BillingStoreProduct[] = items.map((item) => {
        const list = item.type === "subs" ? subsList : inAppList;
        const match = list.find((entry) => entry.id === item.productId);
        const base = {
          productId: item.productId,
          type: item.type,
          ...(item.basePlanId ? { basePlanId: item.basePlanId } : {}),
        };
        if (!match || !isNonEmptyString(match.displayPrice)) {
          return { ...base, status: "unavailable" };
        }
        return {
          ...base,
          status: "available",
          displayPrice: match.displayPrice,
          ...(isNonEmptyString(match.currency) ? { currency: match.currency } : {}),
          ...(typeof match.price === "number" && Number.isFinite(match.price)
            ? { priceAmount: match.price }
            : {}),
        };
      });

      return { v: 1, requestId, sessionId, action: "PRODUCTS", ok: true, data: { products } };
    } catch (error) {
      warnBillingError("fetchStoreProducts", error);
      return makeErrorResult(
        requestId,
        sessionId,
        "PRODUCTS",
        "STORE_UNAVAILABLE",
        "스토어 상품 정보를 불러오지 못했습니다."
      );
    }
  };

  const purchase = async (
    requestId: string,
    sessionId: string,
    intent: BillingPurchaseIntent
  ): Promise<BillingResultPayload> => {
    const expiresAtMs = Date.parse(intent.expiresAt);
    if (Number.isNaN(expiresAtMs) || expiresAtMs <= Date.now()) {
      return makeErrorResult(
        requestId,
        sessionId,
        "PURCHASE",
        "EXPIRED_CHECKOUT",
        "구매 준비 시간이 만료되었습니다. 다시 시도해 주세요."
      );
    }

    const trimmedAccountId = intent.accountId.trim();
    if (!UUID_PATTERN.test(trimmedAccountId)) {
      return makeErrorResult(
        requestId,
        sessionId,
        "PURCHASE",
        "INVALID_REQUEST",
        "결제 계정 식별자 형식이 올바르지 않아요."
      );
    }
    if (activePurchase) {
      return makeErrorResult(
        requestId,
        sessionId,
        "PURCHASE",
        "PURCHASE_IN_PROGRESS",
        "이미 진행 중인 결제가 있습니다."
      );
    }

    let resolveAttempt!: (result: BillingResultPayload) => void;
    const resultPromise = new Promise<BillingResultPayload>((resolve) => {
      resolveAttempt = resolve;
    });
    const timer = setTimeout(() => {
      warnBillingError("purchaseTimeout", { code: "purchase-timeout" });
      failActivePurchase(
        attempt,
        "STORE_UNAVAILABLE",
        "결제 확인 시간이 초과되었어요. 결제를 완료하셨다면 잠시 기다리거나 구매 복원을 시도해 주세요."
      );
    }, PURCHASE_TIMEOUT_MS);
    const attempt: ActivePurchaseAttempt = {
      requestId,
      sessionId,
      checkoutId: intent.checkoutId,
      productId: intent.productId,
      type: intent.type,
      ...(intent.replaceProductId ? { replaceProductId: intent.replaceProductId } : {}),
      accountId: trimmedAccountId,
      timer,
      resolve: resolveAttempt,
    };
    activePurchase = attempt;

    try {
      start();
    } catch (error) {
      handlePurchaseError(error, attempt);
      return resultPromise;
    }

    if (!(await ensureConnected())) {
      failActivePurchase(attempt, "STORE_UNAVAILABLE", "App Store 결제 서비스에 연결할 수 없어요.");
      return resultPromise;
    }
    if (activePurchase !== attempt) return resultPromise;

    const attemptGeneration = accountStateGeneration;
    const appleRequest = {
      sku: intent.productId,
      appAccountToken: trimmedAccountId,
      andDangerouslyFinishTransactionAutomatically: false,
    };
    let requestPromise: ReturnType<typeof requestPurchase>;
    try {
      requestPromise =
        intent.type === "subs"
          ? requestPurchase({ type: "subs", request: { apple: appleRequest } })
          : requestPurchase({ type: "in-app", request: { apple: appleRequest } });
    } catch (error) {
      handlePurchaseError(error, attempt);
      return resultPromise;
    }

    requestPromise
      .then(async (resolved) => {
        if (activePurchase !== attempt || accountStateGeneration !== attemptGeneration) return;
        const resolvedPurchases = extractResolvedPurchases(resolved);
        const matched = resolvedPurchases.find(
          (candidate) =>
            matchesActiveAttempt(candidate, attempt) &&
            extractNumericTransactionId(candidate) !== null
        );
        if (matched) {
          handlePurchaseUpdated(matched);
          return;
        }
        if (attempt.type !== "subs") return;

        try {
          const owned = await runWithReconnect(() =>
            getAvailablePurchases({
              alsoPublishToEventListenerIOS: false,
              onlyIncludeActiveItemsIOS: true,
            })
          );
          if (activePurchase !== attempt || accountStateGeneration !== attemptGeneration) return;

          const matchedOwned = (owned ?? [])
            .map(toIOSPurchase)
            .find(
              (candidate) =>
                matchesActiveAttempt(candidate, attempt) &&
                extractNumericTransactionId(candidate) !== null
            );
          if (matchedOwned) {
            handlePurchaseUpdated(matchedOwned);
            return;
          }
        } catch (error) {
          warnBillingError("purchaseFallback", error);
          if (activePurchase !== attempt || accountStateGeneration !== attemptGeneration) return;
        }

        const directActiveCandidates = resolvedPurchases.filter(
          (candidate) =>
            candidate.purchaseState === "purchased" &&
            !hasRenewalTarget(candidate) &&
            extractNumericTransactionId(candidate) !== null
        );
        if (directActiveCandidates.length === 1) {
          settleAttemptWithPurchase(attempt, directActiveCandidates[0]);
        }
      })
      .catch((error) => {
        if (activePurchase !== attempt) return;
        handlePurchaseError(error, attempt);
      });

    return resultPromise;
  };

  const restore = async (
    requestId: string,
    sessionId: string
  ): Promise<BillingResultPayload> => {
    if (!(await ensureConnected())) {
      return makeErrorResult(
        requestId,
        sessionId,
        "RESTORE",
        "STORE_UNAVAILABLE",
        "App Store 결제 서비스에 연결할 수 없습니다."
      );
    }

    const generation = accountStateGeneration;
    try {
      await runWithReconnect(() => syncIOS());
      if (accountStateGeneration !== generation) {
        return { v: 1, requestId, sessionId, action: "RESTORE", ok: true, data: { receipts: [] } };
      }

      const pendingIds = new Set<string>();
      try {
        const pendingTransactions = await runWithReconnect(() => getPendingTransactionsIOS());
        for (const raw of pendingTransactions ?? []) {
          const proof = extractNumericTransactionId(toIOSPurchase(raw));
          if (proof) pendingIds.add(proof);
        }
      } catch (pendingError) {
        warnBillingError("restorePending", pendingError);
      }

      const owned = await runWithReconnect(() =>
        getAvailablePurchases({
          alsoPublishToEventListenerIOS: false,
          onlyIncludeActiveItemsIOS: true,
        })
      );
      if (accountStateGeneration !== generation) {
        return { v: 1, requestId, sessionId, action: "RESTORE", ok: true, data: { receipts: [] } };
      }

      const receipts: BillingReceipt[] = [];
      const seenProofs = new Set<string>();
      for (const raw of owned ?? []) {
        const purchaseItem = toIOSPurchase(raw);
        if (purchaseItem.purchaseState !== "purchased") continue;
        const proof = extractNumericTransactionId(purchaseItem);
        if (!proof || seenProofs.has(proof)) continue;
        const receipt = toReceipt(purchaseItem, { bufferForDelivery: pendingIds.has(proof) });
        if (!receipt) continue;
        seenProofs.add(receipt.proof);
        receipts.push(receipt);
      }

      return { v: 1, requestId, sessionId, action: "RESTORE", ok: true, data: { receipts } };
    } catch (error) {
      if (isUserCancelledError(error)) {
        return makeErrorResult(
          requestId,
          sessionId,
          "RESTORE",
          "PURCHASE_FAILED",
          "App Store 인증이 취소되어 구매 복원을 완료하지 못했어요."
        );
      }
      warnBillingError("restore", error);
      return makeErrorResult(
        requestId,
        sessionId,
        "RESTORE",
        "STORE_UNAVAILABLE",
        "구매 내역을 불러오지 못했습니다."
      );
    }
  };

  const finish = async (
    requestId: string,
    sessionId: string,
    deliveryId: string
  ): Promise<BillingResultPayload> => {
    const pendingPurchase = pendingPurchasesByDeliveryId.get(deliveryId);
    const entry = pendingDeliveriesById.get(deliveryId);

    if (!pendingPurchase) {
      if (entry) {
        finishedProofs.add(entry.receipt.proof);
        pendingDeliveriesById.delete(deliveryId);
      }
      return {
        v: 1,
        requestId,
        sessionId,
        action: "FINISH",
        ok: true,
        data: { deliveryId, finished: Boolean(entry) },
      };
    }

    const generation = accountStateGeneration;
    if (!(await ensureConnected())) {
      return makeErrorResult(
        requestId,
        sessionId,
        "FINISH",
        "STORE_UNAVAILABLE",
        "결제 마무리를 완료하지 못했어요. 잠시 후 다시 시도해 주세요."
      );
    }
    if (accountStateGeneration !== generation) {
      return makeErrorResult(
        requestId,
        sessionId,
        "FINISH",
        "PURCHASE_FAILED",
        "계정 상태가 변경되어 결제를 마무리하지 못했어요."
      );
    }

    try {
      const finishResult: unknown = await finishTransaction({
        purchase: pendingPurchase,
        isConsumable: false,
      });
      if (finishResult === false) {
        throw { code: "finish-failed" };
      }
    } catch (error) {
      markDisconnectedIfNeeded(error);
      warnBillingError("finishTransaction", error);
      return makeErrorResult(
        requestId,
        sessionId,
        "FINISH",
        "STORE_UNAVAILABLE",
        "결제 마무리를 완료하지 못했어요. 잠시 후 다시 시도해 주세요."
      );
    }

    if (accountStateGeneration === generation) {
      const proof = entry?.receipt.proof ?? extractNumericTransactionId(pendingPurchase);
      if (proof) finishedProofs.add(proof);
      pendingDeliveriesById.delete(deliveryId);
      pendingPurchasesByDeliveryId.delete(deliveryId);
    }

    return {
      v: 1,
      requestId,
      sessionId,
      action: "FINISH",
      ok: true,
      data: { deliveryId, finished: true },
    };
  };

  const openManageSubscriptions = (): Promise<boolean> => {
    if (Platform.OS !== "ios") return Promise.resolve(false);
    if (manageSubscriptionsPromise) return manageSubscriptionsPromise;

    const task = (async () => {
      if (!(await ensureConnected())) return false;

      const generation = accountStateGeneration;
      let changedPurchases: PurchaseIOS[];
      try {
        changedPurchases = (await showManageSubscriptionsIOS()) ?? [];
      } catch (error) {
        markDisconnectedIfNeeded(error);
        warnBillingError("showManageSubscriptions", error);
        return false;
      }

      if (accountStateGeneration !== generation) return true;

      const receipts: BillingReceipt[] = [];
      const seenProofs = new Set<string>();
      for (const raw of changedPurchases) {
        const receipt = toReceipt(toIOSPurchase(raw), { bufferForDelivery: false });
        if (!receipt || seenProofs.has(receipt.proof)) continue;
        seenProofs.add(receipt.proof);
        receipts.push(receipt);
      }

      if (receipts.length === 0) {
        try {
          const owned = await runWithReconnect(() =>
            getAvailablePurchases({
              alsoPublishToEventListenerIOS: false,
              onlyIncludeActiveItemsIOS: true,
            })
          );
          if (accountStateGeneration !== generation) return true;

          const eligible = (owned ?? [])
            .map(toIOSPurchase)
            .filter(
              (purchaseItem) =>
                purchaseItem.purchaseState === "purchased" &&
                isNonEmptyString(purchaseItem.appAccountToken) &&
                extractNumericTransactionId(purchaseItem) !== null &&
                isNonEmptyString(purchaseItem.productId)
            );
          const preferred = eligible.find(isLikelySubscription) ?? eligible[0];
          if (preferred) {
            const receipt = toReceipt(preferred, { bufferForDelivery: false });
            if (receipt) receipts.push(receipt);
          }
        } catch (error) {
          warnBillingError("manageSubscriptionsSync", error);
          return true;
        }
      }

      emitDelivery(receipts);
      return true;
    })().finally(() => {
      if (manageSubscriptionsPromise === task) manageSubscriptionsPromise = null;
    });

    manageSubscriptionsPromise = task;
    return task;
  };

  const resetAccountState = (
    reason: "logout" | "account_changed" = "logout"
  ): void => {
    accountStateGeneration += 1;
    pendingRefreshPromise = null;
    if (activePurchase) {
      failActivePurchase(
        activePurchase,
        "PURCHASE_FAILED",
        reason === "logout"
          ? "로그아웃으로 결제가 중단되었어요."
          : "계정 상태가 변경되어 결제가 중단되었어요."
      );
    }
    clearAccountCollections();
  };

  const resetForTests = (): void => {
    removeUpdatedListener?.();
    removeErrorListener?.();
    removeUpdatedListener = null;
    removeErrorListener = null;
    listenersStarted = false;
    isConnected = false;
    hasConnectedSession = false;
    connectPromise = null;
    pendingRefreshPromise = null;
    manageSubscriptionsPromise = null;
    accountStateGeneration += 1;
    activeSessionId = null;
    activeSender = null;
    lastKnownUrl = undefined;
    if (activePurchase) {
      clearTimeout(activePurchase.timer);
      activePurchase = null;
    }
    deliverySequence = 0;
    clearAccountCollections();
  };

  return {
    start,
    connect,
    refreshPendingDeliveries,
    fetchStoreProducts,
    purchase,
    restore,
    finish,
    openManageSubscriptions,
    onWebViewUrlChange,
    resetAccountState,
    resetForTests,
  };
};

export const iosBillingService = createIOSBillingService();

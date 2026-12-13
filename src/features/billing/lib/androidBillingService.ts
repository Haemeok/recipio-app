import { Platform } from "react-native";
import {
  fetchProducts,
  getAvailablePurchases,
  initConnection,
  isUserCancelledError,
  purchaseErrorListener,
  purchaseUpdatedListener,
  requestPurchase,
  type Product,
  type ProductSubscription,
  type Purchase,
  type PurchaseAndroid,
  type SubscriptionReplacementModeAndroid,
} from "expo-iap";

import type {
  BillingDeliveryPayload,
  BillingErrorCode,
  BillingProductQueryItem,
  BillingPurchaseIntent,
  BillingReceipt,
  BillingResultPayload,
  BillingStoreProduct,
  BridgeResponseType,
} from "@/shared/types";
import { selectAndroidOffer } from "../model/selectAndroidOffer";
import { isTrustedBillingOrigin } from "../model/trustedOrigin";

type SendToWebView = <T>(type: BridgeResponseType, payload: T) => void;

type ActivePurchaseAttempt = {
  requestId: string;
  sessionId: string;
  checkoutId: number;
  productId: string;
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
const MAX_OBFUSCATED_ACCOUNT_ID_LENGTH = 64;
const SAFE_ERROR_CODE_PATTERN = /^[a-z0-9-]{1,64}$/;
const PURCHASE_FAILED_MESSAGE = "Google Play 결제를 완료하지 못했어요.";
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

const REPLACEMENT_MODE_MAP: Record<string, SubscriptionReplacementModeAndroid> = {
  "with-time-proration": "with-time-proration",
  "charge-prorated-price": "charge-prorated-price",
  "charge-full-price": "charge-full-price",
  "without-proration": "without-proration",
  deferred: "deferred",
  "keep-existing": "keep-existing",
};

const NUMERIC_REPLACEMENT_MODE_MAP: Record<number, SubscriptionReplacementModeAndroid> = {
  1: "with-time-proration",
  2: "charge-prorated-price",
  3: "without-proration",
  5: "charge-full-price",
  6: "deferred",
};

const normalizeReplacementMode = (
  raw: string | number
): SubscriptionReplacementModeAndroid | null => {
  if (typeof raw === "number") {
    return Number.isInteger(raw) ? (NUMERIC_REPLACEMENT_MODE_MAP[raw] ?? null) : null;
  }
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase().replace(/_/g, "-");
  return REPLACEMENT_MODE_MAP[normalized] ?? null;
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const getUtf8ByteLength = (value: string): number => {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(value).length;
  }
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
};

const isValidObfuscatedAccountId = (value: string): boolean =>
  value.length > 0 &&
  value.length <= MAX_OBFUSCATED_ACCOUNT_ID_LENGTH &&
  getUtf8ByteLength(value) <= MAX_OBFUSCATED_ACCOUNT_ID_LENGTH;

const extractErrorCode = (error: unknown): string | null => {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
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
  const code = extractErrorCode(error) ?? "unknown";
  console.warn(`[AndroidBilling] ${stage} failed`, code);
};

const makeOfferCacheKey = (productId: string, basePlanId: string): string =>
  `${productId}::${basePlanId}`;

const toAndroidPurchase = (purchase: Purchase): PurchaseAndroid =>
  purchase as PurchaseAndroid;

const isSuspendedAndroidPurchase = (purchase: PurchaseAndroid): boolean =>
  purchase.isSuspendedAndroid === true;

const createAndroidBillingService = () => {
  let isConnected = false;
  let hasConnectedSession = false;
  let connectPromise: Promise<boolean> | null = null;
  let pendingRefreshPromise: Promise<void> | null = null;
  let accountStateGeneration = 0;
  let listenersStarted = false;
  let removeUpdatedListener: (() => void) | null = null;
  let removeErrorListener: (() => void) | null = null;
  let activeSessionId: string | null = null;
  let activeSender: SendToWebView | null = null;
  let lastKnownUrl: string | undefined = undefined;
  let activePurchase: ActivePurchaseAttempt | null = null;
  let deliverySequence = 0;

  const offerTokenCache = new Map<string, string>();
  const pendingDeliveriesById = new Map<string, PendingDeliveryEntry>();
  const deliveryIdByProof = new Map<string, string>();
  const finishedProofs = new Set<string>();

  const nextDeliveryId = (): string => {
    deliverySequence += 1;
    return `android-delivery-${Date.now()}-${deliverySequence}`;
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
      makePurchaseError(attempt.requestId, attempt.sessionId, code, message)
    );

  const markDisconnectedIfNeeded = (error: unknown): boolean => {
    if (!isConnectionResetError(error)) return false;
    isConnected = false;
    return true;
  };

  const runWithReconnect = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (!markDisconnectedIfNeeded(error)) {
        throw error;
      }
      if (!(await ensureConnected())) {
        throw error;
      }
      try {
        return await operation();
      } catch (retryError) {
        markDisconnectedIfNeeded(retryError);
        throw retryError;
      }
    }
  };

  const toReceipt = (
    purchase: PurchaseAndroid,
    options?: ToReceiptOptions
  ): BillingReceipt | null => {
    const proof = purchase.purchaseToken;
    if (!isNonEmptyString(proof)) return null;
    if (purchase.purchaseState !== "purchased" && purchase.purchaseState !== "pending") {
      return null;
    }

    const checkoutId = options?.checkoutId;
    const bufferForDelivery = options?.bufferForDelivery ?? true;
    const existingId = deliveryIdByProof.get(proof);
    const deliveryId = existingId ?? nextDeliveryId();
    deliveryIdByProof.set(proof, deliveryId);

    const receipt: BillingReceipt = {
      deliveryId,
      platform: "GOOGLE",
      productId: purchase.productId,
      proof,
      state: purchase.purchaseState === "purchased" ? "PURCHASED" : "PENDING",
      ...(checkoutId !== undefined ? { checkoutId } : {}),
      ...(isNonEmptyString(purchase.obfuscatedAccountIdAndroid)
        ? { obfuscatedAccountId: purchase.obfuscatedAccountIdAndroid }
        : {}),
    };

    if (bufferForDelivery && receipt.state === "PURCHASED") {
      pendingDeliveriesById.set(deliveryId, { receipt });
    }

    return receipt;
  };

  const emitDelivery = (receipts: BillingReceipt[]): void => {
    if (receipts.length === 0 || !activeSender || !activeSessionId) return;
    if (lastKnownUrl !== undefined && !isTrustedBillingOrigin(lastKnownUrl)) return;
    const payload: BillingDeliveryPayload = {
      v: 1,
      sessionId: activeSessionId,
      receipts,
    };
    activeSender("BILLING_DELIVERY", payload);
  };

  const onWebViewUrlChange = (url: string): void => {
    lastKnownUrl = url;
    if (!isTrustedBillingOrigin(url)) return;
    const pending: BillingReceipt[] = [];
    for (const { receipt } of pendingDeliveriesById.values()) {
      if (!finishedProofs.has(receipt.proof)) {
        pending.push(receipt);
      }
    }
    emitDelivery(pending);
  };

  const handlePurchaseUpdated = (rawPurchase: Purchase): void => {
    const purchase = toAndroidPurchase(rawPurchase);
    const current = activePurchase;
    const matchesActivePurchase =
      current !== null &&
      (purchase.productId === current.productId ||
        (current.replaceProductId !== undefined &&
          purchase.productId === current.replaceProductId));

    if (matchesActivePurchase) {
      if (isSuspendedAndroidPurchase(purchase)) {
        warnBillingError("purchaseUpdated", { code: "purchase-suspended" });
        failActivePurchase(current, "PURCHASE_FAILED", PURCHASE_FAILED_MESSAGE);
        return;
      }

      const receipt = toReceipt(purchase, { checkoutId: current.checkoutId });
      if (!receipt) {
        const reasonCode = !isNonEmptyString(purchase.purchaseToken)
          ? "empty-purchase-token"
          : `purchase-state-${String(purchase.purchaseState)}`;
        warnBillingError("purchaseUpdated", { code: reasonCode });
        failActivePurchase(current, "PURCHASE_FAILED", PURCHASE_FAILED_MESSAGE);
        return;
      }

      if (activeSessionId !== null && current.sessionId !== activeSessionId) {
        failActivePurchase(current, "PURCHASE_FAILED", SESSION_CHANGED_MESSAGE);
        if (!finishedProofs.has(receipt.proof)) {
          emitDelivery([receipt]);
        }
        return;
      }

      settleActivePurchase(current, {
        v: 1,
        requestId: current.requestId,
        sessionId: current.sessionId,
        action: "PURCHASE",
        ok: true,
        data: {
          outcome: receipt.state,
          receipts: [receipt],
        },
      });
      return;
    }

    if (isSuspendedAndroidPurchase(purchase)) return;
    const receipt = toReceipt(purchase);
    if (!receipt || finishedProofs.has(receipt.proof)) return;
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
      settleActivePurchase(current, {
        v: 1,
        requestId: current.requestId,
        sessionId: current.sessionId,
        action: "PURCHASE",
        ok: true,
        data: {
          outcome: "CANCELLED",
          receipts: [],
        },
      });
      return;
    }

    warnBillingError("purchase", error);
    failActivePurchase(current, "PURCHASE_FAILED", PURCHASE_FAILED_MESSAGE);
  };

  const ensureConnected = (): Promise<boolean> => {
    if (Platform.OS !== "android") return Promise.resolve(false);
    if (isConnected) return Promise.resolve(true);
    if (connectPromise) return connectPromise;

    const task = (async () => {
      try {
        const ok = await initConnection();
        isConnected = Boolean(ok);
        return isConnected;
      } catch (error) {
        isConnected = false;
        warnBillingError("initConnection", error);
        return false;
      }
    })().finally(() => {
      if (connectPromise === task) {
        connectPromise = null;
      }
    });

    connectPromise = task;
    return task;
  };

  const start = (): (() => void) => {
    if (Platform.OS !== "android" || listenersStarted) {
      return () => undefined;
    }
    listenersStarted = true;
    const updatedSub = purchaseUpdatedListener(handlePurchaseUpdated);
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

  const collectPendingAndUnacknowledged = async (): Promise<BillingReceipt[]> => {
    const generation = accountStateGeneration;
    const deduped = new Map<string, BillingReceipt>();

    for (const { receipt } of pendingDeliveriesById.values()) {
      if (!finishedProofs.has(receipt.proof)) {
        deduped.set(receipt.proof, receipt);
      }
    }

    try {
      const owned = await runWithReconnect(() =>
        getAvailablePurchases({ includeSuspendedAndroid: false })
      );
      if (accountStateGeneration !== generation) {
        return [];
      }
      for (const raw of owned ?? []) {
        const purchase = toAndroidPurchase(raw);
        if (isSuspendedAndroidPurchase(purchase)) continue;
        if (purchase.purchaseState !== "purchased") continue;
        if (purchase.isAcknowledgedAndroid === true) continue;
        const receipt = toReceipt(purchase);
        if (!receipt || finishedProofs.has(receipt.proof)) continue;
        if (!deduped.has(receipt.proof)) {
          deduped.set(receipt.proof, receipt);
        }
      }
    } catch (error) {
      warnBillingError("collectPending", error);
      if (accountStateGeneration !== generation) {
        return [];
      }
    }

    return [...deduped.values()];
  };

  const refreshPendingDeliveries = (): Promise<void> => {
    if (Platform.OS !== "android" || !hasConnectedSession || !activeSessionId || !activeSender) {
      return Promise.resolve();
    }
    if (pendingRefreshPromise) {
      return pendingRefreshPromise;
    }

    const targetSessionId = activeSessionId;
    const targetGeneration = accountStateGeneration;

    const task = (async () => {
      if (!(await ensureConnected())) return;
      if (activeSessionId !== targetSessionId || accountStateGeneration !== targetGeneration) {
        return;
      }
      const deliveries = await collectPendingAndUnacknowledged();
      if (activeSessionId !== targetSessionId || accountStateGeneration !== targetGeneration) {
        return;
      }
      emitDelivery(deliveries);
    })().finally(() => {
      if (pendingRefreshPromise === task) {
        pendingRefreshPromise = null;
      }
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
    if (sourceUrl) {
      lastKnownUrl = sourceUrl;
    }
    if (previousSessionId !== sessionId) {
      hasConnectedSession = false;
    }
    if (activePurchase && activePurchase.sessionId !== sessionId) {
      failActivePurchase(activePurchase, "PURCHASE_FAILED", SESSION_CHANGED_MESSAGE);
    }
    start();

    const targetGeneration = accountStateGeneration;
    const connected = await ensureConnected();
    if (activeSessionId === sessionId) {
      hasConnectedSession = connected;
    }
    const response: BillingResultPayload = {
      v: 1,
      requestId,
      sessionId,
      action: "CONNECT",
      ok: true,
      data: {
        platform: "GOOGLE",
        connected,
      },
    };

    sendToWebView("BILLING_RESULT", response);

    if (connected && activeSessionId === sessionId && accountStateGeneration === targetGeneration) {
      const deliveries = await collectPendingAndUnacknowledged();
      if (activeSessionId === sessionId && accountStateGeneration === targetGeneration) {
        emitDelivery(deliveries);
      }
    }

    return response;
  };

  const fetchStoreProducts = async (
    requestId: string,
    sessionId: string,
    items: BillingProductQueryItem[]
  ): Promise<BillingResultPayload> => {
    if (!(await ensureConnected())) {
      return {
        v: 1,
        requestId,
        sessionId,
        action: "PRODUCTS",
        ok: false,
        error: {
          code: "STORE_UNAVAILABLE",
          message: "Google Play 결제 서비스에 연결할 수 없습니다.",
        },
      };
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
        if (item.type === "subs") {
          const match = subsList.find((entry) => entry.id === item.productId);
          if (!match || !isNonEmptyString(item.basePlanId)) {
            return {
              productId: item.productId,
              type: "subs",
              ...(item.basePlanId ? { basePlanId: item.basePlanId } : {}),
              status: "unavailable",
            };
          }

          const offer = selectAndroidOffer(match, item.basePlanId);
          if (!offer) {
            return {
              productId: item.productId,
              type: "subs",
              basePlanId: item.basePlanId,
              status: "unavailable",
            };
          }

          offerTokenCache.set(makeOfferCacheKey(item.productId, item.basePlanId), offer.offerToken);
          return {
            productId: item.productId,
            type: "subs",
            basePlanId: item.basePlanId,
            status: "available",
            displayPrice: offer.displayPrice,
            ...(offer.currency ? { currency: offer.currency } : {}),
            ...(offer.priceAmount !== undefined ? { priceAmount: offer.priceAmount } : {}),
            offerToken: offer.offerToken,
          };
        }

        const match = inAppList.find((entry) => entry.id === item.productId);
        if (!match || !isNonEmptyString(match.displayPrice)) {
          return {
            productId: item.productId,
            type: "in-app",
            status: "unavailable",
          };
        }

        return {
          productId: item.productId,
          type: "in-app",
          status: "available",
          displayPrice: match.displayPrice,
          ...(isNonEmptyString(match.currency) ? { currency: match.currency } : {}),
          ...(typeof match.price === "number" ? { priceAmount: match.price } : {}),
        };
      });

      return {
        v: 1,
        requestId,
        sessionId,
        action: "PRODUCTS",
        ok: true,
        data: { products },
      };
    } catch (error) {
      warnBillingError("fetchStoreProducts", error);
      return {
        v: 1,
        requestId,
        sessionId,
        action: "PRODUCTS",
        ok: false,
        error: {
          code: "STORE_UNAVAILABLE",
          message: "스토어 상품 정보를 불러오지 못했습니다.",
        },
      };
    }
  };

  const makePurchaseError = (
    requestId: string,
    sessionId: string,
    code: BillingErrorCode,
    message: string
  ): BillingResultPayload => ({
    v: 1,
    requestId,
    sessionId,
    action: "PURCHASE",
    ok: false,
    error: { code, message },
  });

  const purchase = async (
    requestId: string,
    sessionId: string,
    intent: BillingPurchaseIntent
  ): Promise<BillingResultPayload> => {
    const expiresAtMs = Date.parse(intent.expiresAt);
    if (Number.isNaN(expiresAtMs) || expiresAtMs <= Date.now()) {
      return makePurchaseError(
        requestId,
        sessionId,
        "EXPIRED_CHECKOUT",
        "구매 준비 시간이 만료되었습니다. 다시 시도해 주세요."
      );
    }

    const trimmedAccountId = intent.accountId.trim();
    if (!isValidObfuscatedAccountId(trimmedAccountId)) {
      return makePurchaseError(
        requestId,
        sessionId,
        "INVALID_REQUEST",
        "결제 계정 식별자 형식이 올바르지 않아요."
      );
    }

    if (activePurchase) {
      return makePurchaseError(
        requestId,
        sessionId,
        "PURCHASE_IN_PROGRESS",
        "이미 진행 중인 결제가 있습니다."
      );
    }

    let resolvedOfferToken: string | undefined;
    if (intent.type === "subs") {
      const cached = isNonEmptyString(intent.basePlanId)
        ? offerTokenCache.get(makeOfferCacheKey(intent.productId, intent.basePlanId))
        : undefined;
      resolvedOfferToken = isNonEmptyString(intent.offerToken) ? intent.offerToken : cached;
      if (!isNonEmptyString(resolvedOfferToken)) {
        return makePurchaseError(
          requestId,
          sessionId,
          "OFFER_UNAVAILABLE",
          "선택한 구독 요금제 정보를 확인할 수 없습니다."
        );
      }
    }

    let replacementMode: SubscriptionReplacementModeAndroid | undefined;
    const replaceProductId =
      intent.type === "subs" && isNonEmptyString(intent.replaceProductId)
        ? intent.replaceProductId.trim()
        : undefined;

    if (replaceProductId) {
      const normalizedMode =
        intent.googleReplacementMode === undefined
          ? "deferred"
          : normalizeReplacementMode(intent.googleReplacementMode);
      if (!normalizedMode) {
        return makePurchaseError(
          requestId,
          sessionId,
          "INVALID_REQUEST",
          "지원하지 않는 구독 변경 방식이에요. 앱을 최신 버전으로 확인해 주세요."
        );
      }
      replacementMode = normalizedMode;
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
      ...(replaceProductId ? { replaceProductId } : {}),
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
      failActivePurchase(attempt, "STORE_UNAVAILABLE", "Google Play 결제 서비스에 연결할 수 없어요.");
      return resultPromise;
    }
    if (activePurchase !== attempt) return resultPromise;

    let replacementPurchaseToken: string | undefined;
    if (replaceProductId) {
      let owned: Purchase[];
      try {
        owned =
          (await runWithReconnect(() =>
            getAvailablePurchases({ includeSuspendedAndroid: false })
          )) ?? [];
      } catch (error) {
        warnBillingError("lookupReplacementPurchase", error);
        failActivePurchase(
          attempt,
          "STORE_UNAVAILABLE",
          "기존 구독 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요."
        );
        return resultPromise;
      }
      if (activePurchase !== attempt) return resultPromise;

      const existing = owned
        .map(toAndroidPurchase)
        .find(
          (item) =>
            item.productId === replaceProductId &&
            !isSuspendedAndroidPurchase(item) &&
            item.purchaseState === "purchased" &&
            isNonEmptyString(item.purchaseToken) &&
            (!isNonEmptyString(item.obfuscatedAccountIdAndroid) ||
              item.obfuscatedAccountIdAndroid.trim() === trimmedAccountId)
        );

      if (!existing || !isNonEmptyString(existing.purchaseToken)) {
        failActivePurchase(attempt, "OFFER_UNAVAILABLE", "변경할 기존 구독 정보를 찾을 수 없어요.");
        return resultPromise;
      }
      replacementPurchaseToken = existing.purchaseToken;
    }

    let requestPromise: ReturnType<typeof requestPurchase>;
    try {
      requestPromise =
        intent.type === "subs"
          ? requestPurchase({
              type: "subs",
              request: {
                google: {
                  skus: [intent.productId],
                  subscriptionOffers: [
                    { sku: intent.productId, offerToken: resolvedOfferToken as string },
                  ],
                  obfuscatedAccountId: trimmedAccountId,
                  ...(replaceProductId && replacementPurchaseToken && replacementMode
                    ? {
                        purchaseToken: replacementPurchaseToken,
                        subscriptionProductReplacementParams: {
                          oldProductId: replaceProductId,
                          replacementMode,
                        },
                      }
                    : {}),
                },
              },
            })
          : requestPurchase({
              type: "in-app",
              request: {
                google: {
                  skus: [intent.productId],
                  obfuscatedAccountId: trimmedAccountId,
                },
              },
            });
    } catch (error) {
      handlePurchaseError(error, attempt);
      return resultPromise;
    }

    requestPromise
      .then((resolved) => {
        if (!replaceProductId || activePurchase !== attempt || !Array.isArray(resolved)) {
          return;
        }
        if (resolved.length > 0) {
          const matched = resolved.find((entry) => {
            const candidate = toAndroidPurchase(entry);
            return (
              candidate.productId === attempt.productId ||
              candidate.productId === replaceProductId
            );
          });
          if (matched) {
            handlePurchaseUpdated(matched);
            return;
          }
        }
        if (replacementMode !== "deferred") {
          return;
        }
        settleActivePurchase(attempt, {
          v: 1,
          requestId: attempt.requestId,
          sessionId: attempt.sessionId,
          action: "PURCHASE",
          ok: true,
          data: {
            outcome: "PURCHASED",
            receipts: [],
          },
        });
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
      return {
        v: 1,
        requestId,
        sessionId,
        action: "RESTORE",
        ok: false,
        error: {
          code: "STORE_UNAVAILABLE",
          message: "Google Play 결제 서비스에 연결할 수 없습니다.",
        },
      };
    }

    try {
      const owned = await runWithReconnect(() =>
        getAvailablePurchases({ includeSuspendedAndroid: false })
      );
      const receipts: BillingReceipt[] = [];
      const seenProofs = new Set<string>();

      for (const raw of owned ?? []) {
        const purchaseItem = toAndroidPurchase(raw);
        if (isSuspendedAndroidPurchase(purchaseItem)) continue;
        if (purchaseItem.purchaseState !== "purchased") continue;
        const receipt = toReceipt(purchaseItem, {
          bufferForDelivery: purchaseItem.isAcknowledgedAndroid !== true,
        });
        if (!receipt || seenProofs.has(receipt.proof)) continue;
        seenProofs.add(receipt.proof);
        receipts.push(receipt);
      }

      return {
        v: 1,
        requestId,
        sessionId,
        action: "RESTORE",
        ok: true,
        data: { receipts },
      };
    } catch (error) {
      warnBillingError("restore", error);
      return {
        v: 1,
        requestId,
        sessionId,
        action: "RESTORE",
        ok: false,
        error: {
          code: "STORE_UNAVAILABLE",
          message: "구매 내역을 불러오지 못했습니다.",
        },
      };
    }
  };

  const finish = (
    requestId: string,
    sessionId: string,
    deliveryId: string
  ): BillingResultPayload => {
    const entry = pendingDeliveriesById.get(deliveryId);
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
      data: {
        deliveryId,
        finished: Boolean(entry),
      },
    };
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
    pendingDeliveriesById.clear();
    deliveryIdByProof.clear();
    finishedProofs.clear();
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
    accountStateGeneration += 1;
    activeSessionId = null;
    activeSender = null;
    lastKnownUrl = undefined;
    if (activePurchase) {
      clearTimeout(activePurchase.timer);
      activePurchase = null;
    }
    deliverySequence = 0;
    offerTokenCache.clear();
    pendingDeliveriesById.clear();
    deliveryIdByProof.clear();
    finishedProofs.clear();
  };

  return {
    start,
    connect,
    refreshPendingDeliveries,
    fetchStoreProducts,
    purchase,
    restore,
    finish,
    onWebViewUrlChange,
    resetAccountState,
    resetForTests,
  };
};

export const androidBillingService = createAndroidBillingService();

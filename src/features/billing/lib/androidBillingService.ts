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
  resolve: (result: BillingResultPayload) => void;
};

type PendingDeliveryEntry = {
  receipt: BillingReceipt;
};

const REPLACEMENT_MODE_MAP: Record<string, SubscriptionReplacementModeAndroid> = {
  "with-time-proration": "with-time-proration",
  "charge-prorated-price": "charge-prorated-price",
  "charge-full-price": "charge-full-price",
  "without-proration": "without-proration",
  deferred: "deferred",
  "keep-existing": "keep-existing",
};

const normalizeReplacementMode = (
  raw: string | number
): SubscriptionReplacementModeAndroid | null => {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase().replace(/_/g, "-");
  return REPLACEMENT_MODE_MAP[normalized] ?? null;
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const makeOfferCacheKey = (productId: string, basePlanId: string): string =>
  `${productId}::${basePlanId}`;

const toAndroidPurchase = (purchase: Purchase): PurchaseAndroid =>
  purchase as PurchaseAndroid;

const isSuspendedAndroidPurchase = (purchase: PurchaseAndroid): boolean =>
  purchase.isSuspendedAndroid === true;

const createAndroidBillingService = () => {
  let isConnected = false;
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

  const toReceipt = (
    purchase: PurchaseAndroid,
    checkoutId?: number
  ): BillingReceipt | null => {
    const proof = purchase.purchaseToken;
    if (!isNonEmptyString(proof)) return null;
    if (purchase.purchaseState !== "purchased" && purchase.purchaseState !== "pending") {
      return null;
    }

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

    if (receipt.state === "PURCHASED") {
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
    if (isSuspendedAndroidPurchase(purchase)) return;

    const current = activePurchase;
    const matchesActivePurchase =
      current !== null &&
      (purchase.productId === current.productId ||
        (current.replaceProductId !== undefined &&
          purchase.productId === current.replaceProductId));

    if (matchesActivePurchase) {
      const receipt = toReceipt(purchase, current.checkoutId);
      if (!receipt) return;
      activePurchase = null;
      current.resolve({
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

    const receipt = toReceipt(purchase);
    if (!receipt || finishedProofs.has(receipt.proof)) return;
    emitDelivery([receipt]);
  };

  const handlePurchaseError = (error: unknown): void => {
    const current = activePurchase;
    if (!current) return;
    activePurchase = null;

    if (isUserCancelledError(error)) {
      current.resolve({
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

    current.resolve({
      v: 1,
      requestId: current.requestId,
      sessionId: current.sessionId,
      action: "PURCHASE",
      ok: false,
      error: {
        code: "PURCHASE_FAILED",
        message: "Google Play 결제를 완료하지 못했어요.",
      },
    });
  };

  const ensureConnected = async (): Promise<boolean> => {
    if (Platform.OS !== "android") return false;
    if (isConnected) return true;
    try {
      const ok = await initConnection();
      isConnected = Boolean(ok);
      return isConnected;
    } catch {
      return false;
    }
  };

  const start = (): (() => void) => {
    if (Platform.OS !== "android" || listenersStarted) {
      return () => undefined;
    }
    listenersStarted = true;
    const updatedSub = purchaseUpdatedListener(handlePurchaseUpdated);
    const errorSub = purchaseErrorListener(handlePurchaseError);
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
    const deduped = new Map<string, BillingReceipt>();

    for (const { receipt } of pendingDeliveriesById.values()) {
      if (!finishedProofs.has(receipt.proof)) {
        deduped.set(receipt.proof, receipt);
      }
    }

    try {
      const owned = await getAvailablePurchases({ includeSuspendedAndroid: false });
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
    } catch {
      // keep already-buffered deliveries even if Play query fails
    }

    return [...deduped.values()];
  };

  const connect = async (
    requestId: string,
    sessionId: string,
    sendToWebView: SendToWebView,
    sourceUrl?: string
  ): Promise<BillingResultPayload> => {
    activeSessionId = sessionId;
    activeSender = sendToWebView;
    if (sourceUrl) {
      lastKnownUrl = sourceUrl;
    }
    start();

    const connected = await ensureConnected();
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

    if (connected) {
      const deliveries = await collectPendingAndUnacknowledged();
      emitDelivery(deliveries);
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
      const [subsRaw, inAppRaw] = await Promise.all([
        subSkus.length > 0 ? fetchProducts({ skus: subSkus, type: "subs" }) : Promise.resolve([]),
        inAppSkus.length > 0
          ? fetchProducts({ skus: inAppSkus, type: "in-app" })
          : Promise.resolve([]),
      ]);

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
    } catch {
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

    start();
    if (!(await ensureConnected())) {
      return makePurchaseError(
        requestId,
        sessionId,
        "STORE_UNAVAILABLE",
        "Google Play 결제 서비스에 연결할 수 없어요."
      );
    }

    let replacementPurchaseToken: string | undefined;
    if (replaceProductId) {
      let owned: Purchase[];
      try {
        owned = (await getAvailablePurchases({ includeSuspendedAndroid: false })) ?? [];
      } catch {
        return makePurchaseError(
          requestId,
          sessionId,
          "STORE_UNAVAILABLE",
          "기존 구독 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요."
        );
      }

      const existing = owned
        .map(toAndroidPurchase)
        .find(
          (item) =>
            item.productId === replaceProductId &&
            !isSuspendedAndroidPurchase(item) &&
            item.purchaseState === "purchased" &&
            isNonEmptyString(item.purchaseToken)
        );

      if (!existing || !isNonEmptyString(existing.purchaseToken)) {
        return makePurchaseError(
          requestId,
          sessionId,
          "OFFER_UNAVAILABLE",
          "변경할 기존 구독 정보를 찾을 수 없어요."
        );
      }
      replacementPurchaseToken = existing.purchaseToken;
    }

    return new Promise<BillingResultPayload>((resolve) => {
      const attempt: ActivePurchaseAttempt = {
        requestId,
        sessionId,
        checkoutId: intent.checkoutId,
        productId: intent.productId,
        ...(replaceProductId ? { replaceProductId } : {}),
        accountId: intent.accountId,
        resolve,
      };
      activePurchase = attempt;

      const requestPromise =
        intent.type === "subs"
          ? requestPurchase({
              type: "subs",
              request: {
                google: {
                  skus: [intent.productId],
                  subscriptionOffers: [
                    { sku: intent.productId, offerToken: resolvedOfferToken as string },
                  ],
                  obfuscatedAccountId: intent.accountId,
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
                  obfuscatedAccountId: intent.accountId,
                },
              },
            });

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
          activePurchase = null;
          attempt.resolve({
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
          handlePurchaseError(error);
        });
    });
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
      const owned = await getAvailablePurchases({ includeSuspendedAndroid: false });
      const receipts: BillingReceipt[] = [];
      const seenProofs = new Set<string>();

      for (const raw of owned ?? []) {
        const purchaseItem = toAndroidPurchase(raw);
        if (isSuspendedAndroidPurchase(purchaseItem)) continue;
        if (purchaseItem.purchaseState !== "purchased") continue;
        const receipt = toReceipt(purchaseItem);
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
    } catch {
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

  const resetForTests = (): void => {
    removeUpdatedListener?.();
    removeErrorListener?.();
    removeUpdatedListener = null;
    removeErrorListener = null;
    listenersStarted = false;
    isConnected = false;
    activeSessionId = null;
    activeSender = null;
    lastKnownUrl = undefined;
    activePurchase = null;
    deliverySequence = 0;
    offerTokenCache.clear();
    pendingDeliveriesById.clear();
    deliveryIdByProof.clear();
    finishedProofs.clear();
  };

  return {
    start,
    connect,
    fetchStoreProducts,
    purchase,
    restore,
    finish,
    onWebViewUrlChange,
    resetForTests,
  };
};

export const androidBillingService = createAndroidBillingService();

import { Platform } from "react-native";

import {
  androidBillingService,
  iosBillingService,
  isTrustedBillingOrigin,
} from "@/features/billing";
import type {
  BillingProductQueryItem,
  BillingPurchaseIntent,
  BillingRequestPayload,
} from "@/shared/types";
import type { BridgeHandler } from "./types";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const isProductQueryItem = (value: unknown): value is BillingProductQueryItem => {
  if (!isObject(value)) return false;
  if (!isNonEmptyString(value.productId)) return false;
  if (value.type !== "subs" && value.type !== "in-app") return false;
  if (value.basePlanId !== undefined && !isNonEmptyString(value.basePlanId)) return false;
  return true;
};

const isReplacementModeValue = (value: unknown): value is string | number =>
  isNonEmptyString(value) || (typeof value === "number" && Number.isInteger(value));

const isPurchaseIntent = (value: unknown): value is BillingPurchaseIntent => {
  if (!isObject(value)) return false;
  if (typeof value.checkoutId !== "number" || !Number.isFinite(value.checkoutId)) return false;
  if (!isNonEmptyString(value.productId)) return false;
  if (value.type !== "subs" && value.type !== "in-app") return false;
  if (!isNonEmptyString(value.accountId)) return false;
  if (!isNonEmptyString(value.expiresAt)) return false;
  if (value.basePlanId !== undefined && !isNonEmptyString(value.basePlanId)) return false;
  if (value.offerToken !== undefined && !isNonEmptyString(value.offerToken)) return false;
  if (value.replaceProductId !== undefined && !isNonEmptyString(value.replaceProductId)) {
    return false;
  }
  if (
    value.googleReplacementMode !== undefined &&
    !isReplacementModeValue(value.googleReplacementMode)
  ) {
    return false;
  }
  return true;
};

const isBillingRequestPayload = (payload: unknown): payload is BillingRequestPayload => {
  if (!isObject(payload)) return false;
  if (payload.v !== 1) return false;
  if (!isNonEmptyString(payload.requestId)) return false;
  if (!isNonEmptyString(payload.sessionId)) return false;

  switch (payload.action) {
    case "CONNECT":
    case "RESTORE":
      return true;
    case "PRODUCTS":
      return Array.isArray(payload.products) && payload.products.every(isProductQueryItem);
    case "PURCHASE":
      return isPurchaseIntent(payload.intent);
    case "FINISH":
      return isNonEmptyString(payload.deliveryId);
    default:
      return false;
  }
};

const getPlatformBillingService = () => {
  if (Platform.OS === "android") return androidBillingService;
  if (Platform.OS === "ios") return iosBillingService;
  return null;
};

export const billingHandler: BridgeHandler = {
  handle: async ({ payload }, context) => {
    if (!context || !isTrustedBillingOrigin(context.sourceUrl) || !isBillingRequestPayload(payload)) {
      return;
    }

    const service = getPlatformBillingService();
    if (!service) {
      context.sendToWebView("BILLING_RESULT", {
        v: 1,
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        action: payload.action,
        ok: false,
        error: {
          code: "UNSUPPORTED_PLATFORM",
          message: "현재 플랫폼 결제는 아직 연결되지 않았습니다.",
        },
      });
      return;
    }

    switch (payload.action) {
      case "CONNECT":
        await service.connect(
          payload.requestId,
          payload.sessionId,
          context.sendToWebView,
          context.sourceUrl
        );
        return;

      case "PRODUCTS": {
        const result = await service.fetchStoreProducts(
          payload.requestId,
          payload.sessionId,
          payload.products
        );
        context.sendToWebView("BILLING_RESULT", result);
        return;
      }

      case "PURCHASE": {
        const result = await service.purchase(
          payload.requestId,
          payload.sessionId,
          payload.intent
        );
        context.sendToWebView("BILLING_RESULT", result);
        return;
      }

      case "RESTORE": {
        const result = await service.restore(payload.requestId, payload.sessionId);
        context.sendToWebView("BILLING_RESULT", result);
        return;
      }

      case "FINISH": {
        const result = await service.finish(
          payload.requestId,
          payload.sessionId,
          payload.deliveryId
        );
        context.sendToWebView("BILLING_RESULT", result);
        return;
      }
    }
  },
};

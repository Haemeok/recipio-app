import { Platform } from "react-native";
import { fetchProducts, initConnection, type Product, type ProductSubscription } from "expo-iap";
import { WEBVIEW_BASE_URL } from "@/shared/config";
import type { BridgeHandler } from "./types";

type QuoteRequest = {
  v: 1;
  requestId: string;
  productId: string;
} & (
  | { platform: "ios" }
  | { platform: "android"; basePlanId: string }
);

type Quote =
  | { status: "available"; displayPrice: string }
  | { status: "unavailable" | "failed" };

const INFINITE_RECURRING = 1;
const storeOrigin = new URL(WEBVIEW_BASE_URL).origin;
const storeWwwOrigin = new URL(WEBVIEW_BASE_URL);
storeWwwOrigin.hostname = "www." + storeWwwOrigin.hostname;

const hasTrustedOrigin = (sourceUrl: string | undefined): boolean => {
  if (!sourceUrl) return false;
  try {
    const { origin } = new URL(sourceUrl);
    return origin === storeOrigin || origin === storeWwwOrigin.origin;
  } catch {
    return false;
  }
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const isQuoteRequest = (payload: unknown): payload is QuoteRequest => {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("v" in payload) ||
    payload.v !== 1 ||
    !("requestId" in payload) ||
    !isNonEmptyString(payload.requestId) ||
    !("productId" in payload) ||
    !isNonEmptyString(payload.productId) ||
    !("platform" in payload)
  ) {
    return false;
  }

  return (
    payload.platform === "ios" ||
    (payload.platform === "android" &&
      "basePlanId" in payload &&
      isNonEmptyString(payload.basePlanId))
  );
};

const getDisplayPrice = (
  request: QuoteRequest,
  product: Product | ProductSubscription
): string | undefined => {
  if (request.platform === "ios") return product.displayPrice;
  if (!("subscriptionOffers" in product)) return undefined;

  return product.subscriptionOffers
    ?.filter((offer) => offer.basePlanIdAndroid === request.basePlanId)
    .flatMap((offer) => offer.pricingPhasesAndroid?.pricingPhaseList ?? [])
    .find((phase) => phase.recurrenceMode === INFINITE_RECURRING)
    ?.formattedPrice;
};

const fetchQuote = async (request: QuoteRequest): Promise<Quote> => {
  if (request.platform !== Platform.OS) return { status: "unavailable" };

  try {
    if (!(await initConnection())) return { status: "failed" };

    const products = await fetchProducts({
      skus: [request.productId],
      type: "subs",
    });
    const product = products?.find(
      (entry) => entry.id === request.productId && entry.platform === request.platform
    );
    if (!product) return { status: "unavailable" };

    const displayPrice = getDisplayPrice(request, product);
    return isNonEmptyString(displayPrice)
      ? { status: "available", displayPrice }
      : { status: "unavailable" };
  } catch {
    return { status: "failed" };
  }
};

export const storeSubscriptionQuoteHandler: BridgeHandler = {
  handle: async ({ payload }, context) => {
    if (!context || !hasTrustedOrigin(context.sourceUrl) || !isQuoteRequest(payload)) {
      return;
    }

    const quote = await fetchQuote(payload);
    context.sendToWebView("STORE_SUBSCRIPTION_QUOTE_RESULT", {
      v: 1,
      requestId: payload.requestId,
      ...quote,
    });
  },
};

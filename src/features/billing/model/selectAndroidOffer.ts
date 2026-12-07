import type { ProductSubscription, SubscriptionOffer } from "expo-iap";

const INFINITE_RECURRING = 1;

export type SelectedAndroidOffer = {
  displayPrice: string;
  currency?: string;
  priceAmount?: number;
  offerToken: string;
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const getRecurringPhase = (offer: SubscriptionOffer) =>
  offer.pricingPhasesAndroid?.pricingPhaseList?.find(
    (phase) => phase.recurrenceMode === INFINITE_RECURRING
  );

const isBasePlanOffer = (offer: SubscriptionOffer): boolean => {
  if (!isNonEmptyString(offer.id)) return true;
  const phases = offer.pricingPhasesAndroid?.pricingPhaseList ?? [];
  return phases.length === 1 && phases[0]?.recurrenceMode === INFINITE_RECURRING;
};

export const selectAndroidOffer = (
  product: ProductSubscription,
  basePlanId: string
): SelectedAndroidOffer | null => {
  if (!("subscriptionOffers" in product) || !Array.isArray(product.subscriptionOffers)) {
    return null;
  }

  const candidates = product.subscriptionOffers.filter(
    (offer) =>
      offer.basePlanIdAndroid === basePlanId &&
      isNonEmptyString(offer.offerTokenAndroid)
  );
  if (candidates.length === 0) return null;

  const chosen = candidates.find(isBasePlanOffer) ?? candidates[0];
  const offerToken = chosen.offerTokenAndroid;
  if (!isNonEmptyString(offerToken)) return null;

  const recurringPhase = getRecurringPhase(chosen);
  const displayPrice = recurringPhase?.formattedPrice ?? chosen.displayPrice;
  if (!isNonEmptyString(displayPrice)) return null;

  const currency =
    recurringPhase?.priceCurrencyCode ??
    (isNonEmptyString(chosen.currency) ? chosen.currency : undefined) ??
    (isNonEmptyString(product.currency) ? product.currency : undefined);

  return {
    displayPrice,
    currency,
    priceAmount: typeof chosen.price === "number" ? chosen.price : undefined,
    offerToken,
  };
};

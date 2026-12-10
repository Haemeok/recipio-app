import type { BridgeMessage, BridgeMessageType } from "@/shared/types";
import {
  hapticHandler,
  imageActionHandler,
  shareHandler,
  pushTokenHandler,
  pickImageHandler,
  takePhotoHandler,
  notificationHandler,
  reviewHandler,
  authStateHandler,
  billingHandler,
  type BridgeHandler,
  type HandlerContext,
} from "./handlers";

import { storeSubscriptionQuoteHandler } from "./handlers/storeSubscriptionQuoteHandler";

const handlers: Partial<Record<BridgeMessageType, BridgeHandler>> = {
  STORE_SUBSCRIPTION_QUOTE_REQUEST: storeSubscriptionQuoteHandler,
  BILLING_REQUEST: billingHandler,
  HAPTIC: hapticHandler,
  SHARE: shareHandler,
  REQUEST_PUSH_TOKEN: pushTokenHandler,
  PICK_IMAGE: pickImageHandler,
  TAKE_PHOTO: takePhotoHandler,
  NOTIFICATION: notificationHandler,
  REQUEST_REVIEW: reviewHandler,
  AUTH_STATE_CHANGED: authStateHandler,
  IMAGE_ACTION: imageActionHandler,
};

export const messageRouter = {
  route: async (
    message: BridgeMessage,
    context?: HandlerContext
  ): Promise<void> => {
    const handler = handlers[message.type];

    if (!handler) {
      console.warn(`[MessageRouter] No handler for type: ${message.type}`);
      return;
    }

    await handler.handle(message, context);
  },

  parse: (data: string): BridgeMessage | null => {
    try {
      return JSON.parse(data) as BridgeMessage;
    } catch {
      console.warn("[MessageRouter] Failed to parse message:", data);
      return null;
    }
  },
};

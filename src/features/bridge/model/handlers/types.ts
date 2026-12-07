import type { RefObject } from "react";
import type { View } from "react-native";
import type { WebView } from "react-native-webview";
import type { BridgeMessage, BridgeResponseType } from "@/shared/types";

export interface HandlerContext {
  sourceUrl?: string;
  webViewRef: RefObject<WebView | null>;
  captureTargetRef: RefObject<View | null>;
  sendToWebView: <T>(type: BridgeResponseType, payload: T) => void;
}

export interface BridgeHandler<T = unknown> {
  handle(message: BridgeMessage<T>, context?: HandlerContext): Promise<void> | void;
}

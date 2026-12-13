import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import type { View } from "react-native";
import type { WebView, WebViewMessageEvent } from "react-native-webview";
import type { BridgeMessage, BridgeResponseType, ConsolePayload } from "@/shared/types";
import { getTrustedBillingOrigins } from "@/features/billing";
import type { HandlerContext } from "../model/handlers";
import { messageRouter } from "../model";

type UseBridgeOptions = {
  webViewRef: RefObject<WebView | null>;
  captureTargetRef: RefObject<View | null>;
  onBridgeMessage?: (message: BridgeMessage, sourceUrl?: string) => void;
};

export const useBridge = ({
  webViewRef,
  captureTargetRef,
  onBridgeMessage,
}: UseBridgeOptions) => {
  const onBridgeMessageRef = useRef(onBridgeMessage);
  useEffect(() => {
    onBridgeMessageRef.current = onBridgeMessage;
  }, [onBridgeMessage]);

  const sendToWebView = useCallback(
    <T>(type: BridgeResponseType, payload: T) => {
      const message = JSON.stringify({ type, payload });
      const isBillingResponse =
        type === "BILLING_RESULT" ||
        type === "BILLING_DELIVERY" ||
        type === "STORE_SUBSCRIPTION_QUOTE_RESULT";
      const dispatchLine = `window.dispatchEvent(new MessageEvent('message', { data: ${message} }));`;
      const script = isBillingResponse
        ? `
        (function() {
          var allowed = ${JSON.stringify(getTrustedBillingOrigins())};
          if (allowed.indexOf(window.location.origin) !== -1) {
            ${dispatchLine}
          }
        })();
        true;
      `
        : `
        (function() {
          ${dispatchLine}
        })();
        true;
      `;
      webViewRef.current?.injectJavaScript(script);
    },
    [webViewRef]
  );

  const context: HandlerContext = useMemo(
    () => ({
      webViewRef,
      captureTargetRef,
      sendToWebView,
    }),
    [webViewRef, captureTargetRef, sendToWebView]
  );

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const message = messageRouter.parse(event.nativeEvent.data);

      if (!message) {
        console.log("[Bridge] Failed to parse:", event.nativeEvent.data);
        return;
      }

      // 웹뷰 콘솔 로그는 바로 출력 (디버깅용)
      if (message.type === "CONSOLE") {
        const { level, message: msg } = message.payload as ConsolePayload;
        console.log(`[WebView:${level}]`, msg);
        return;
      }

      // HAPTIC은 매 탭마다 발화해 노이즈가 큼 — 디버깅용 로그에서 제외.
      // BILLING_REQUEST는 구매 증거·계정 ID를 포함할 수 있어 payload를 로그에 남기지 않음.
      if (message.type === "BILLING_REQUEST") {
        const action =
          typeof message.payload === "object" &&
          message.payload !== null &&
          "action" in message.payload
            ? (message.payload as { action?: unknown }).action
            : undefined;
        console.log("[Bridge] Message: BILLING_REQUEST", action);
      } else if (message.type !== "HAPTIC") {
        console.log("[Bridge] Message:", message.type, message.payload);
      }
      onBridgeMessageRef.current?.(message, event.nativeEvent.url);
      messageRouter.route(message, { ...context, sourceUrl: event.nativeEvent.url });
    },
    [context]
  );

  return { onMessage, sendToWebView };
};

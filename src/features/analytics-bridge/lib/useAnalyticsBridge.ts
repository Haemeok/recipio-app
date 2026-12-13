import { useCallback, useRef } from "react";

import type { AppContextPayload, BridgeResponseType } from "@/shared/types";

import { collectAppContext } from "./collectAppContext";

type Sender = <T>(type: BridgeResponseType, payload: T) => void;

export const useAnalyticsBridge = (sendToWebView: Sender) => {
  const cachedRef = useRef<AppContextPayload | null>(null);
  const inflightRef = useRef<Promise<AppContextPayload> | null>(null);

  const sendAppContext = useCallback(async () => {
    if (!cachedRef.current) {
      if (!inflightRef.current) {
        inflightRef.current = collectAppContext().finally(() => {
          inflightRef.current = null;
        });
      }
      cachedRef.current = await inflightRef.current;
    }
    sendToWebView("APP_CONTEXT", cachedRef.current);
  }, [sendToWebView]);

  return { sendAppContext };
};

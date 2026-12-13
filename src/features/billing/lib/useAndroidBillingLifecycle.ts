import { useEffect, useRef } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import { androidBillingService } from "./androidBillingService";
import { iosBillingService } from "./iosBillingService";

const isBackgroundState = (state: AppStateStatus): boolean =>
  state === "background" || state === "inactive";

const getPlatformBillingService = () => {
  if (Platform.OS === "android") return androidBillingService;
  if (Platform.OS === "ios") return iosBillingService;
  return null;
};

export const useBillingLifecycle = (
  currentUrl?: string,
  isOffline = false
): void => {
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const wasOfflineRef = useRef<boolean>(isOffline);

  useEffect(() => {
    const service = getPlatformBillingService();
    if (!service) {
      return () => undefined;
    }

    const stopListeners = service.start();
    appStateRef.current = AppState.currentState;
    const subscription = AppState.addEventListener("change", (nextState) => {
      const previousState = appStateRef.current;
      appStateRef.current = nextState;
      if (isBackgroundState(previousState) && nextState === "active") {
        void service.refreshPendingDeliveries();
      }
    });

    return () => {
      subscription.remove();
      stopListeners();
    };
  }, []);

  useEffect(() => {
    const service = getPlatformBillingService();
    if (service && currentUrl) {
      service.onWebViewUrlChange(currentUrl);
    }
  }, [currentUrl]);

  useEffect(() => {
    const wasOffline = wasOfflineRef.current;
    wasOfflineRef.current = isOffline;
    if (wasOffline && !isOffline) {
      const service = getPlatformBillingService();
      if (service) {
        void service.refreshPendingDeliveries();
      }
    }
  }, [isOffline]);
};

export const useAndroidBillingLifecycle = useBillingLifecycle;

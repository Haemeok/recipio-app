import { useEffect, useRef } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import { androidBillingService } from "./androidBillingService";

const isBackgroundState = (state: AppStateStatus): boolean =>
  state === "background" || state === "inactive";

export const useAndroidBillingLifecycle = (currentUrl?: string): void => {
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);

  useEffect(() => {
    const stopListeners = androidBillingService.start();
    if (Platform.OS !== "android") {
      return stopListeners;
    }

    appStateRef.current = AppState.currentState;
    const subscription = AppState.addEventListener("change", (nextState) => {
      const previousState = appStateRef.current;
      appStateRef.current = nextState;
      if (isBackgroundState(previousState) && nextState === "active") {
        void androidBillingService.refreshPendingDeliveries();
      }
    });

    return () => {
      subscription.remove();
      stopListeners();
    };
  }, []);

  useEffect(() => {
    if (currentUrl) {
      androidBillingService.onWebViewUrlChange(currentUrl);
    }
  }, [currentUrl]);
};

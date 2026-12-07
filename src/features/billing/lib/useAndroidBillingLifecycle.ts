import { useEffect } from "react";
import { androidBillingService } from "./androidBillingService";

export const useAndroidBillingLifecycle = (currentUrl?: string): void => {
  useEffect(() => {
    return androidBillingService.start();
  }, []);

  useEffect(() => {
    if (currentUrl) {
      androidBillingService.onWebViewUrlChange(currentUrl);
    }
  }, [currentUrl]);
};

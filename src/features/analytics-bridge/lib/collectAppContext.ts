import Constants from "expo-constants";
import * as Device from "expo-device";
import { Platform } from "react-native";

import { getNotificationStatus } from "@/features/push-notification";
import type { AppContextPayload } from "@/shared/types";

export async function collectAppContext(): Promise<AppContextPayload> {
  const pushPermission = await getNotificationStatus();

  return {
    v: 1,
    isNativeApp: true,
    appVersion: Constants.expoConfig?.version ?? "unknown",
    platform: Platform.OS as "ios" | "android",
    osVersion: Device.osVersion ?? "",
    deviceModel: Device.modelName ?? "",
    pushPermission,
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    capabilities: {
      imageCapture: "native-crop-v1",
    },
  };
}

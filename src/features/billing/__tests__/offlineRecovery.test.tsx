import React from "react";
import { BackHandler, Platform, StyleSheet, ToastAndroid } from "react-native";
import TestRenderer, { act } from "react-test-renderer";

const mockRefreshNetwork = jest.fn();
const mockSendAppContext = jest.fn();
const mockAndroidRefreshPending = jest.fn();
const mockIosRefreshPending = jest.fn();
const mockAndroidStart = jest.fn(() => jest.fn());
const mockIosStart = jest.fn(() => jest.fn());
const mockAndroidUrlChange = jest.fn();
const mockIosUrlChange = jest.fn();
const mockOpenManageSubscriptions = jest.fn();
const mockGetNotificationStatus = jest.fn();
const mockWebViewGoBack = jest.fn();
const mockWebViewReload = jest.fn();
const mockWebViewInjectJs = jest.fn();
const mockMessageRoute = jest.fn();

let mockNetworkState = {
  isConnected: true as boolean | null,
  isInternetReachable: true as boolean | null,
  isOffline: false,
  refresh: mockRefreshNetwork,
};
let mockNavState = {
  canGoBack: true,
  currentUrl: "https://www.recipio.kr/membership",
  onNavigationStateChange: jest.fn(),
};
let mockCookiesRestored = true;
let backPressListener: (() => boolean | null | undefined) | null = null;
let mockMainWebViewMountCount = 0;
let mockMainWebViewUnmountCount = 0;
let mockCapturedWebViewProps: {
  onMessage?: (event: { nativeEvent: { data: string; url?: string } }) => void;
  onLoad?: () => void;
  onLoadEnd?: () => void;
  onError?: () => void;
} = {};

jest.mock("expo-status-bar", () => ({
  StatusBar: () => null,
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock("@/shared/lib/network", () => ({
  useNetworkStatus: () => mockNetworkState,
}));

jest.mock("@/features/analytics-bridge", () => ({
  useAnalyticsBridge: () => ({
    sendAppContext: mockSendAppContext,
  }),
}));

jest.mock("@/shared/lib/cookie-backup", () => ({
  useCookieLifecycle: () => ({
    cookiesRestored: mockCookiesRestored,
  }),
}));

jest.mock("@/features/webview-nav-state", () => ({
  useWebViewNavState: () => mockNavState,
}));

jest.mock("@/features/social-auth", () => ({
  useSocialAuth: () => ({
    handleSocialLogin: jest.fn(),
  }),
}));

jest.mock("@/features/webview-navigation", () => ({
  createNavigationGate: () => () => true,
}));

jest.mock("@/features/push-notification", () => ({
  getNotificationStatus: () => mockGetNotificationStatus(),
}));

jest.mock("@/features/share-intent", () => ({
  ShareIntentProvider: ({ children }: { children: React.ReactNode }) => children,
  useShareIntent: () => ({
    shareTargetUrl: null,
    clearShareTarget: jest.fn(),
  }),
}));

jest.mock("@/shared/lib/auth-diag", () => ({
  useForegroundResumeDiag: jest.fn(),
}));

jest.mock("@/shared/lib/cookie-diag", () => ({
  useCookieSnapshotTimer: jest.fn(),
}));

jest.mock("@/features/keyboard-bridge", () => ({
  useKeyboardBridge: jest.fn(),
}));

jest.mock("@/shared/lib/webview-entry", () => ({
  useWebViewEntry: () => ({
    enqueue: jest.fn(),
    markReady: jest.fn(),
  }),
}));

jest.mock("@/features/deep-link", () => ({
  useDeepLink: jest.fn(),
}));

jest.mock("@/widgets/debug-overlay", () => ({
  DebugOverlay: () => null,
}));

jest.mock("@/widgets/floating-back-bar", () => ({
  FloatingBackBar: () => null,
}));

jest.mock("@/widgets/offline-screen", () => {
  const ReactLocal = require("react");
  return {
    OfflineScreen: ({ onRetry }: { onRetry: () => void }) =>
      ReactLocal.createElement("OfflineScreenMock", { onRetry }),
  };
});

jest.mock("@/widgets/main-webview", () => {
  const ReactLocal = require("react");
  return {
    MainWebView: ReactLocal.forwardRef(
      (
        props: {
          onMessage: (event: { nativeEvent: { data: string; url?: string } }) => void;
          onLoad?: () => void;
          onLoadEnd: () => void;
          onError?: () => void;
        },
        ref: React.ForwardedRef<{
          goBack: () => void;
          reload: () => void;
          injectJavaScript: (script: string) => void;
        }>
      ) => {
        mockCapturedWebViewProps = props;
        ReactLocal.useImperativeHandle(ref, () => ({
          goBack: mockWebViewGoBack,
          reload: mockWebViewReload,
          injectJavaScript: mockWebViewInjectJs,
        }));
        ReactLocal.useEffect(() => {
          mockMainWebViewMountCount += 1;
          return () => {
            mockMainWebViewUnmountCount += 1;
          };
        }, []);
        return ReactLocal.createElement("MainWebViewMock");
      }
    ),
  };
});

jest.mock("@/features/billing/lib/androidBillingService", () => ({
  androidBillingService: {
    start: () => mockAndroidStart(),
    onWebViewUrlChange: (url: string) => mockAndroidUrlChange(url),
    refreshPendingDeliveries: () => mockAndroidRefreshPending(),
  },
}));

jest.mock("@/features/billing/lib/iosBillingService", () => ({
  iosBillingService: {
    start: () => mockIosStart(),
    onWebViewUrlChange: (url: string) => mockIosUrlChange(url),
    refreshPendingDeliveries: () => mockIosRefreshPending(),
    openManageSubscriptions: () => mockOpenManageSubscriptions(),
  },
}));

jest.mock("@/features/bridge/model", () => ({
  messageRouter: {
    parse: (data: string) => {
      try {
        return JSON.parse(data);
      } catch {
        return null;
      }
    },
    route: (message: unknown, context: unknown) => mockMessageRoute(message, context),
  },
}));

import App from "../../../../App";

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
};

beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  mockNetworkState = {
    isConnected: true,
    isInternetReachable: true,
    isOffline: false,
    refresh: mockRefreshNetwork,
  };
  mockNavState = {
    canGoBack: true,
    currentUrl: "https://www.recipio.kr/membership",
    onNavigationStateChange: jest.fn(),
  };
  mockCookiesRestored = true;
  backPressListener = null;
  mockMainWebViewMountCount = 0;
  mockMainWebViewUnmountCount = 0;
  mockCapturedWebViewProps = {};

  mockSendAppContext.mockResolvedValue(undefined);
  mockAndroidRefreshPending.mockResolvedValue(undefined);
  mockIosRefreshPending.mockResolvedValue(undefined);
  mockGetNotificationStatus.mockResolvedValue("granted");

  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_event, handler) => {
    backPressListener = handler;
    return { remove: jest.fn() };
  });
  jest.spyOn(BackHandler, "exitApp").mockImplementation(() => undefined);
  jest.spyOn(ToastAndroid, "show").mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

test("T-16: keeps MainWebView mounted behind OfflineScreen overlay while offline, blocks hidden WebView back navigation, and refreshes pending deliveries on online recovery", async () => {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(App));
  });

  expect(mockMainWebViewMountCount).toBe(1);
  expect(mockMainWebViewUnmountCount).toBe(0);
  expect(tree.root.findAllByType("OfflineScreenMock" as never)).toHaveLength(0);
  expect(mockAndroidRefreshPending).not.toHaveBeenCalled();

  act(() => {
    mockCapturedWebViewProps.onLoad?.();
  });

  mockNetworkState = {
    ...mockNetworkState,
    isConnected: false,
    isInternetReachable: false,
    isOffline: true,
  };
  await act(async () => {
    tree.update(React.createElement(App));
  });

  expect(mockMainWebViewMountCount).toBe(1);
  expect(mockMainWebViewUnmountCount).toBe(0);
  expect(tree.root.findAllByType("OfflineScreenMock" as never)).toHaveLength(1);
  expect(mockAndroidRefreshPending).not.toHaveBeenCalled();

  const hiddenWebViewWrapper = tree.root.findAll(
    (node: { props?: Record<string, unknown> }) =>
      node.props?.pointerEvents === "none" &&
      node.props?.accessibilityElementsHidden === true &&
      node.props?.importantForAccessibility === "no-hide-descendants"
  );
  expect(hiddenWebViewWrapper.length).toBeGreaterThanOrEqual(1);

  const offlineOverlay = tree.root.findAll(
    (node: { props?: Record<string, unknown> }) =>
      node.props?.accessibilityViewIsModal === true &&
      Array.isArray(node.props?.style) &&
      node.props.style.includes(StyleSheet.absoluteFill)
  );
  expect(offlineOverlay.length).toBeGreaterThanOrEqual(1);

  expect(backPressListener).not.toBeNull();
  act(() => {
    backPressListener?.();
  });
  expect(mockWebViewGoBack).not.toHaveBeenCalled();

  mockNetworkState = {
    ...mockNetworkState,
    isConnected: true,
    isInternetReachable: true,
    isOffline: false,
  };
  await act(async () => {
    tree.update(React.createElement(App));
  });
  await flushMicrotasks();

  expect(mockMainWebViewMountCount).toBe(1);
  expect(mockMainWebViewUnmountCount).toBe(0);
  expect(tree.root.findAllByType("OfflineScreenMock" as never)).toHaveLength(0);
  expect(mockWebViewReload).not.toHaveBeenCalled();
  expect(mockAndroidRefreshPending).toHaveBeenCalledTimes(1);

  act(() => {
    backPressListener?.();
  });
  expect(mockWebViewGoBack).toHaveBeenCalledTimes(1);

  await act(async () => {
    tree.unmount();
  });
  expect(mockMainWebViewUnmountCount).toBe(1);
});

test("T-16 (offline cold start): reloads WebView on online recovery when initial load never succeeded or failed, then stops reloading after a successful load", async () => {
  mockNetworkState = {
    ...mockNetworkState,
    isConnected: false,
    isInternetReachable: false,
    isOffline: true,
  };

  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(App));
  });
  expect(mockWebViewReload).not.toHaveBeenCalled();

  mockNetworkState = {
    ...mockNetworkState,
    isConnected: true,
    isInternetReachable: true,
    isOffline: false,
  };
  await act(async () => {
    tree.update(React.createElement(App));
  });
  await flushMicrotasks();

  expect(mockWebViewReload).toHaveBeenCalledTimes(1);

  act(() => {
    mockCapturedWebViewProps.onError?.();
  });
  mockNetworkState = {
    ...mockNetworkState,
    isConnected: false,
    isInternetReachable: false,
    isOffline: true,
  };
  await act(async () => {
    tree.update(React.createElement(App));
  });

  mockNetworkState = {
    ...mockNetworkState,
    isConnected: true,
    isInternetReachable: true,
    isOffline: false,
  };
  await act(async () => {
    tree.update(React.createElement(App));
  });
  await flushMicrotasks();

  expect(mockWebViewReload).toHaveBeenCalledTimes(2);

  act(() => {
    mockCapturedWebViewProps.onLoad?.();
  });

  mockNetworkState = {
    ...mockNetworkState,
    isConnected: false,
    isInternetReachable: false,
    isOffline: true,
  };
  await act(async () => {
    tree.update(React.createElement(App));
  });

  mockNetworkState = {
    ...mockNetworkState,
    isConnected: true,
    isInternetReachable: true,
    isOffline: false,
  };
  await act(async () => {
    tree.update(React.createElement(App));
  });
  await flushMicrotasks();

  expect(mockWebViewReload).toHaveBeenCalledTimes(2);
  expect(mockMainWebViewMountCount).toBe(1);
  expect(mockMainWebViewUnmountCount).toBe(0);

  await act(async () => {
    tree.unmount();
  });
});

test("T-16 (iOS): triggers iosBillingService.refreshPendingDeliveries on offline-to-online recovery", async () => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  mockNetworkState = {
    ...mockNetworkState,
    isConnected: false,
    isInternetReachable: false,
    isOffline: true,
  };

  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(App));
  });
  expect(mockIosRefreshPending).not.toHaveBeenCalled();

  mockNetworkState = {
    ...mockNetworkState,
    isConnected: true,
    isInternetReachable: true,
    isOffline: false,
  };
  await act(async () => {
    tree.update(React.createElement(App));
  });
  await flushMicrotasks();

  expect(mockIosRefreshPending).toHaveBeenCalledTimes(1);
  expect(mockAndroidRefreshPending).not.toHaveBeenCalled();

  await act(async () => {
    tree.unmount();
  });
});

test("T-16 (APP_CONTEXT): reinforces sendAppContext on onLoadEnd and trusted CONNECT/AUTH_STATE_CHANGED bridge messages without firing on HAPTIC or untrusted origins", async () => {
  const logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);

  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(App));
  });

  await act(async () => {
    mockCapturedWebViewProps.onLoadEnd?.();
    await flushMicrotasks();
  });
  expect(mockSendAppContext).toHaveBeenCalledTimes(1);

  act(() => {
    mockCapturedWebViewProps.onMessage?.({
      nativeEvent: {
        url: "https://www.recipio.kr/membership",
        data: JSON.stringify({
          type: "BILLING_REQUEST",
          payload: { v: 1, requestId: "req-1", sessionId: "sess-1", action: "CONNECT" },
        }),
      },
    });
  });
  expect(mockSendAppContext).toHaveBeenCalledTimes(2);

  act(() => {
    mockCapturedWebViewProps.onMessage?.({
      nativeEvent: {
        url: "https://www.recipio.kr/",
        data: JSON.stringify({
          type: "AUTH_STATE_CHANGED",
          payload: { event: "login", userId: "user-1" },
        }),
      },
    });
  });
  expect(mockSendAppContext).toHaveBeenCalledTimes(3);

  act(() => {
    mockCapturedWebViewProps.onMessage?.({
      nativeEvent: {
        url: "https://www.recipio.kr/membership",
        data: JSON.stringify({
          type: "HAPTIC",
          payload: { style: "Light" },
        }),
      },
    });
  });
  expect(mockSendAppContext).toHaveBeenCalledTimes(3);

  act(() => {
    mockCapturedWebViewProps.onMessage?.({
      nativeEvent: {
        url: "https://evil.example/membership",
        data: JSON.stringify({
          type: "BILLING_REQUEST",
          payload: { v: 1, requestId: "req-2", sessionId: "sess-1", action: "CONNECT" },
        }),
      },
    });
  });
  expect(mockSendAppContext).toHaveBeenCalledTimes(3);

  await act(async () => {
    tree.unmount();
  });
  logSpy.mockRestore();
});

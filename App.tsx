import { useCallback, useEffect, useRef } from 'react';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, Platform, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import type { WebView } from 'react-native-webview';
import { useBridge } from '@/features/bridge';
import { useSocialAuth } from '@/features/social-auth';
import { createNavigationGate } from '@/features/webview-navigation';
import { getNotificationStatus } from '@/features/push-notification';
import { useNetworkStatus } from '@/shared/lib/network';
import { useAnalyticsBridge } from '@/features/analytics-bridge';
import { OfflineScreen } from '@/widgets/offline-screen';
import { DebugOverlay } from '@/widgets/debug-overlay';
import { FloatingBackBar } from '@/widgets/floating-back-bar';
import { useCookieLifecycle } from '@/shared/lib/cookie-backup';
import { useShareIntent, ShareIntentProvider } from '@/features/share-intent';
import { isExternalAuthPage } from '@/shared/config';
import { useForegroundResumeDiag } from '@/shared/lib/auth-diag';
import { useCookieSnapshotTimer } from '@/shared/lib/cookie-diag';
import { useWebViewNavState } from '@/features/webview-nav-state';
import { useAndroidBackHandler } from '@/features/android-back';
import { useKeyboardBridge } from '@/features/keyboard-bridge';
import { MainWebView } from '@/widgets/main-webview';
import { useWebViewEntry } from '@/shared/lib/webview-entry';
import { useDeepLink } from '@/features/deep-link';
import { iosBillingService, isTrustedBillingOrigin, useBillingLifecycle } from '@/features/billing';
import type { BridgeMessage } from '@/shared/types';

const shouldReinforceAppContext = (message: BridgeMessage): boolean => {
  if (
    message.type === 'AUTH_STATE_CHANGED' ||
    message.type === 'STORE_SUBSCRIPTION_QUOTE_REQUEST'
  ) {
    return true;
  }
  if (message.type === 'BILLING_REQUEST') {
    const action =
      typeof message.payload === 'object' &&
      message.payload !== null &&
      'action' in message.payload
        ? (message.payload as { action?: unknown }).action
        : undefined;
    return action === 'CONNECT';
  }
  return false;
};

function AppContent() {
  const insets = useSafeAreaInsets();
  const webViewRef = useRef<WebView>(null);
  const captureTargetRef = useRef<View>(null);
  const sendAppContextRef = useRef<(() => Promise<void>) | null>(null);
  const handleBridgeMessage = useCallback((message: BridgeMessage, sourceUrl?: string) => {
    if (!shouldReinforceAppContext(message)) return;
    if (!isTrustedBillingOrigin(sourceUrl)) return;
    void sendAppContextRef.current?.();
  }, []);
  const { onMessage, sendToWebView } = useBridge({
    webViewRef,
    captureTargetRef,
    onBridgeMessage: handleBridgeMessage,
  });
  useKeyboardBridge(sendToWebView);
  const { handleSocialLogin } = useSocialAuth({
    webViewRef,
    sendToWebView,
  });
  useCookieSnapshotTimer(sendToWebView);
  const { shareTargetUrl, clearShareTarget } = useShareIntent();

  const { enqueue, markReady } = useWebViewEntry({ webViewRef });

  useDeepLink({ onUrl: enqueue });

  useEffect(() => {
    if (!shareTargetUrl) return;
    enqueue(shareTargetUrl);
    clearShareTarget();
  }, [shareTargetUrl, clearShareTarget, enqueue]);

  const { isOffline, refresh: refreshNetwork } = useNetworkStatus();
  const { sendAppContext } = useAnalyticsBridge(sendToWebView);
  const hasLoadedSuccessfullyRef = useRef(false);
  const lastLoadFailedRef = useRef(false);
  const wasOfflineRef = useRef(isOffline);

  useEffect(() => {
    sendAppContextRef.current = sendAppContext;
  }, [sendAppContext]);

  const handleWebViewLoad = useCallback(() => {
    hasLoadedSuccessfullyRef.current = true;
    lastLoadFailedRef.current = false;
  }, []);

  const handleWebViewError = useCallback(() => {
    lastLoadFailedRef.current = true;
  }, []);

  useEffect(() => {
    const wasOffline = wasOfflineRef.current;
    wasOfflineRef.current = isOffline;
    if (
      wasOffline &&
      !isOffline &&
      (!hasLoadedSuccessfullyRef.current || lastLoadFailedRef.current)
    ) {
      webViewRef.current?.reload();
    }
  }, [isOffline]);

  const { cookiesRestored } = useCookieLifecycle({ sendToWebView });

  const { canGoBack, currentUrl, onNavigationStateChange } = useWebViewNavState({ sendToWebView });
  useBillingLifecycle(currentUrl, isOffline);

  useForegroundResumeDiag({ sendToWebView });
  useAndroidBackHandler({ webViewRef, canGoBack, isOffline });

  // URL 로드 요청 처리 — createNavigationGate factory로 생성
  const handleShouldStartLoadWithRequest = createNavigationGate({
    handleSocialLogin,
    onOpenManageSubscriptions: iosBillingService.openManageSubscriptions,
  });

  // WebView 로드 완료 시 진입 URL 대기분 처리 + 알림 권한 상태 전송
  const handleWebViewLoadEnd = async () => {
    markReady();

    void sendAppContext();

    const status = await getNotificationStatus();

    const message = JSON.stringify({
      type: 'NOTIFICATION_STATUS',
      payload: { status }
    });

    webViewRef.current?.injectJavaScript(`
      window.dispatchEvent(new MessageEvent('message', { data: ${message} }));
      true;
    `);
  };

  return (
    <SafeAreaView
      style={[styles.container, Platform.OS === 'android' && { paddingBottom: insets.bottom }]}
      edges={['top']}
    >
      <StatusBar style="dark" />
      {!cookiesRestored ? null : (
        <View style={styles.content}>
          <View
            style={styles.webviewContainer}
            pointerEvents={isOffline ? 'none' : 'auto'}
            importantForAccessibility={isOffline ? 'no-hide-descendants' : 'auto'}
            accessibilityElementsHidden={isOffline}
          >
            {Platform.OS === 'android' && isExternalAuthPage(currentUrl) && (
              <FloatingBackBar onPress={() => webViewRef.current?.goBack()} />
            )}
            {__DEV__ && <DebugOverlay webViewRef={webViewRef} sendToWebView={sendToWebView} />}
            <MainWebView
              ref={webViewRef}
              captureTargetRef={captureTargetRef}
              onMessage={onMessage}
              onNavigationStateChange={onNavigationStateChange}
              onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
              onLoad={handleWebViewLoad}
              onLoadEnd={handleWebViewLoadEnd}
              onError={handleWebViewError}
            />
          </View>
          {isOffline && (
            <View
              style={[StyleSheet.absoluteFill, styles.offlineOverlay]}
              pointerEvents="auto"
              accessibilityViewIsModal
            >
              <OfflineScreen onRetry={refreshNetwork} />
            </View>
          )}
        </View>
      )}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ShareIntentProvider>
        <AppContent />
      </ShareIntentProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#fff',
  },
  content: {
    flex: 1,
  },
  webviewContainer: {
    flex: 1,
  },
  offlineOverlay: {
    zIndex: 1000,
    elevation: 1000,
  },
});

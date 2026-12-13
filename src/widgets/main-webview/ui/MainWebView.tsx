import { Platform, StyleSheet, View } from 'react-native';
import Constants from 'expo-constants';
import { forwardRef } from 'react';
import type { ForwardedRef, RefObject } from 'react';
import { WebView } from 'react-native-webview';
import type {
  WebViewMessageEvent,
  WebViewNavigation,
} from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';

import { WEBVIEW_BASE_URL } from '@/shared/config';
import { CONSOLE_BRIDGE_SCRIPT } from '@/shared/lib/console-bridge';

type MainWebViewProps = {
  captureTargetRef: RefObject<View | null>;
  onMessage: (event: WebViewMessageEvent) => void;
  onNavigationStateChange: (navState: WebViewNavigation) => void;
  onShouldStartLoadWithRequest: (request: ShouldStartLoadRequest) => boolean;
  onLoad?: () => void;
  onLoadEnd: () => void;
  onError?: () => void;
};

// recipio.kr을 로드하는 메인 WebView. 모든 props는 호출자(AppContent)가 주입한
// 핸들러. 이 컴포넌트는 ref forwarding과 webview prop 묶음만 담당.
export const MainWebView = forwardRef(
  (
    {
      captureTargetRef,
      onMessage,
      onNavigationStateChange,
      onShouldStartLoadWithRequest,
      onLoad,
      onLoadEnd,
      onError,
    }: MainWebViewProps,
    ref: ForwardedRef<WebView>,
  ) => {
    const appVersion = Constants.expoConfig?.version ?? '0.0.0';
    return (
      <View ref={captureTargetRef} collapsable={false} style={styles.webview}>
        <WebView
          ref={ref}
          allowsLinkPreview={false}
          applicationNameForUserAgent={`RecipioApp/${Platform.OS}/${appVersion}`}
          webviewDebuggingEnabled={__DEV__}
          source={{ uri: WEBVIEW_BASE_URL }}
          style={styles.webview}
          javaScriptEnabled
          domStorageEnabled
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          allowsBackForwardNavigationGestures
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          injectedJavaScript={CONSOLE_BRIDGE_SCRIPT}
          onMessage={onMessage}
          onNavigationStateChange={onNavigationStateChange}
          onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
          onLoad={onLoad}
          onLoadEnd={onLoadEnd}
          onError={onError}
        />
      </View>
    );
  },
);

MainWebView.displayName = 'MainWebView';

const styles = StyleSheet.create({
  webview: {
    flex: 1,
  },
});

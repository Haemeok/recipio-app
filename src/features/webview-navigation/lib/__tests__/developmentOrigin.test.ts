import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
const mockOpenBrowser = jest.fn();
jest.mock('expo-web-browser', () => ({ openBrowserAsync: (...args: unknown[]) => mockOpenBrowser(...args) }));
jest.mock('@/features/social-auth', () => ({ isSocialLoginUrl: () => false }));
const originalDev = __DEV__;
const originalUrl = process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL;
const loadGate = () => {
  Object.defineProperty(globalThis, '__DEV__', { value: true, configurable: true });
  process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL = 'http://192.168.219.101:3000';
  let factory: typeof import('../createNavigationGate').createNavigationGate;
  jest.isolateModules(() => { factory = require('../createNavigationGate').createNavigationGate; });
  return factory!({ handleSocialLogin: jest.fn() });
};
afterEach(() => {
  Object.defineProperty(globalThis, '__DEV__', { value: originalDev, configurable: true });
  if (originalUrl === undefined) delete process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL;
  else process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL = originalUrl;
  mockOpenBrowser.mockReset();
});
test('keeps selected development origin inside the WebView', () => {
  const gate = loadGate();
  expect(gate({ url: 'http://192.168.219.101:3000/recipes', navigationType: 'click', isTopFrame: true } as ShouldStartLoadRequest)).toBe(true);
  expect(mockOpenBrowser).not.toHaveBeenCalled();
});
test.each([
  'https://public.example/path/192.168.219.101',
  'https://public.example/?next=http://192.168.219.101:3000',
  'http://192.168.219.101:9000/recipes',
  'http://192.168.219.101.evil.test:3000/',
])('opens a URL outside the exact development origin externally: %s', (url) => {
  const gate = loadGate();
  expect(gate({ url, navigationType: 'click', isTopFrame: true } as ShouldStartLoadRequest)).toBe(false);
  expect(mockOpenBrowser).toHaveBeenCalledWith(url);
});

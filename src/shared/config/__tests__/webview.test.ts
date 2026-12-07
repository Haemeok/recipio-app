const originalDev = __DEV__;
const originalUrl = process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL;
const loadConfig = (url: string | undefined, dev = true) => {
  Object.defineProperty(globalThis, '__DEV__', { value: dev, configurable: true });
  if (url === undefined) delete process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL;
  else process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL = url;
  let config: typeof import('../webview');
  jest.isolateModules(() => { config = require('../webview'); });
  return config!;
};
beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => {
  Object.defineProperty(globalThis, '__DEV__', { value: originalDev, configurable: true });
  if (originalUrl === undefined) delete process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL;
  else process.env.EXPO_PUBLIC_DEV_WEBVIEW_URL = originalUrl;
  jest.restoreAllMocks();
});

test.each(['192.168.219.101', '172.20.10.8', '10.0.0.2'])(
  'allows physical-device development through private PC address %s', (host) => {
    const config = loadConfig('http://' + host + ':3000/path');
    expect(config.WEBVIEW_BASE_URL).toBe('http://' + host + ':3000');
    expect(config.isDevelopmentWebViewUrl('http://' + host + ':3000/recipes')).toBe(true);
  }
);
test.each(['localhost', '127.0.0.1'])('preserves loopback development host %s', (host) => {
  expect(loadConfig('http://' + host + ':3000').WEBVIEW_BASE_URL).toBe('http://' + host + ':3000');
});
test.each(['http://8.8.8.8:3000', 'http://172.32.0.1:3000', 'http://169.254.1.1:3000',
  'http://192.168.1.2.evil.test', 'http://user:pass@192.168.1.2:3000', 'javascript:alert(1)'])(
  'refuses an unapproved development URL %s', (url) => {
    expect(loadConfig(url).WEBVIEW_BASE_URL).toBe('https://recipio.kr');
  }
);
test('production always uses production even when development env is present', () => {
  const config = loadConfig('http://192.168.219.101:3000', false);
  expect(config.WEBVIEW_BASE_URL).toBe('https://recipio.kr');
  expect(config.INTERNAL_DOMAINS).not.toContain('192.168.219.101');
});
test('missing development env retains production URL', () => {
  expect(loadConfig(undefined).WEBVIEW_BASE_URL).toBe('https://recipio.kr');
});


test('uses an explicitly configured HTTPS development origin for app callbacks', () => {
  const config = loadConfig('https://device.example.test');
  expect(config.WEBVIEW_BASE_URL).toBe('https://device.example.test');
  expect(config.isDevelopmentWebViewUrl('https://device.example.test/recipes')).toBe(true);
  expect(config.isDevelopmentWebViewUrl('https://device.example.test.evil.test/recipes')).toBe(false);
  expect(new URL(config.buildAppCallbackUrl('test-code', 'test-id')).origin).toBe('https://device.example.test');
});
test('production ignores HTTPS development configuration', () => {
  expect(loadConfig('https://device.example.test', false).WEBVIEW_BASE_URL).toBe('https://recipio.kr');
});
test('rejects credentials in HTTPS development configuration', () => {
  expect(loadConfig('https://user:pass@device.example.test').WEBVIEW_BASE_URL).toBe('https://recipio.kr');
});

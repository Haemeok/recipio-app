import { isDevelopmentWebViewUrl, WEBVIEW_BASE_URL } from "@/shared/config";

export const getTrustedBillingOrigins = (): string[] => {
  const base = new URL(WEBVIEW_BASE_URL);
  const origins = [base.origin];

  if (
    base.protocol === "https:" &&
    !base.hostname.startsWith("www.") &&
    base.hostname.includes(".")
  ) {
    const wwwUrl = new URL(WEBVIEW_BASE_URL);
    wwwUrl.hostname = `www.${wwwUrl.hostname}`;
    origins.push(wwwUrl.origin);
  }

  return origins;
};

export const isTrustedBillingOrigin = (url: string | undefined): boolean => {
  if (!url) return false;
  if (isDevelopmentWebViewUrl(url)) return true;
  try {
    const { origin } = new URL(url);
    return getTrustedBillingOrigins().includes(origin);
  } catch {
    return false;
  }
};

export const AUTHENTICATOR_PLAY_STORE = "https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2";

export function authenticatorLink(uri: string, userAgent: string): string {
  if (!uri.startsWith("otpauth://totp/") || /[#;\r\n]/.test(uri)) return AUTHENTICATOR_PLAY_STORE;
  if (!/Android/i.test(userAgent)) return uri;
  return `intent://${uri.slice("otpauth://".length)}#Intent;scheme=otpauth;package=com.google.android.apps.authenticator2;S.browser_fallback_url=${encodeURIComponent(AUTHENTICATOR_PLAY_STORE)};end`;
}
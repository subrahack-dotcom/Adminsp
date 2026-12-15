import { describe, expect, it } from "vitest";
import { AUTHENTICATOR_PLAY_STORE, authenticatorLink } from "@/lib/authenticator-links";

const uri = "otpauth://totp/Admin%20Shops:test?secret=JBSWY3DPEHPK3PXP&issuer=Admin%20Shops";
describe("Authenticator app links", () => {
  it("opens the authenticator on Android with a Play Store fallback when absent", () => {
    const link = authenticatorLink(uri, "Mozilla/5.0 (Linux; Android 14)");
    expect(link).toContain(`intent://${uri.slice(10)}#Intent;scheme=otpauth;package=com.google.android.apps.authenticator2;`);
    const fallback = link.split("S.browser_fallback_url=")[1]?.split(";end")[0];
    expect(decodeURIComponent(fallback ?? "")).toBe(AUTHENTICATOR_PLAY_STORE);
    expect(decodeURIComponent(fallback ?? "")).not.toContain("secret=");
  });
  it("keeps the standard authenticator URI outside Android", () => {
    expect(authenticatorLink(uri, "iPhone")).toBe(uri);
  });
  it("rejects URI values that could inject intent fields", () => {
    expect(authenticatorLink(uri + ";package=other", "Android")).toBe(AUTHENTICATOR_PLAY_STORE);
  });
});
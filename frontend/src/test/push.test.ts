import { describe, expect, it } from "vitest";
import { keyBytes, pushNote, pushPath, pushSupport, sameBytes, subscriptionBody } from "@/lib/push";

describe("Browser notifications", () => {
  it("are offered only where the browser can do them, and say so when the person blocked them", () => {
    expect(pushSupport({ worker: true, manager: true, permission: "default" })).toBe("ok");
    expect(pushSupport({ worker: true, manager: true, permission: "granted" })).toBe("ok");
    expect(pushSupport({ worker: true, manager: true, permission: "denied" })).toBe("blocked");
    expect(pushSupport({ worker: false, manager: true, permission: "default" })).toBe("unsupported");
    expect(pushSupport({ worker: true, manager: false, permission: "default" })).toBe("unsupported");
    expect(pushSupport({ worker: true, manager: true, permission: null })).toBe("unsupported");
    expect(pushNote("blocked")).toMatch(/blocked/);
    expect(pushNote("on")).toMatch(/^On for this browser/);
  });
  it("use the user's bell for a shop user and the admin's own bell for the admin", () => {
    expect(pushPath("/notifications")).toBe("/notifications/push");
    expect(pushPath("/inbox")).toBe("/inbox/push");
  });
  it("turn the server's key into the bytes the browser asks for", () => {
    expect([...keyBytes("AQID-_8")]).toEqual([1, 2, 3, 251, 255]);
    expect(sameBytes(keyBytes("AQID"), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(sameBytes(keyBytes("AQID"), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(sameBytes(keyBytes("AQID"), new Uint8Array([1, 2]))).toBe(false);
  });
  it("send the browser's address and both keys, and nothing when one is missing", () => {
    const full = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", expirationTime: null, keys: { p256dh: "pub", auth: "secret" } };
    expect(subscriptionBody(full)).toEqual({ endpoint: full.endpoint, p256dh: "pub", auth: "secret" });
    expect(subscriptionBody({ ...full, keys: { p256dh: "pub" } })).toBeNull();
    expect(subscriptionBody({ keys: full.keys })).toBeNull();
    expect(subscriptionBody(undefined)).toBeNull();
  });
});

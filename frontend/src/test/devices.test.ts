import { describe, expect, it } from "vitest";
import { countryName, deviceName, placeText } from "@/lib/devices";

describe("Logged-in devices", () => {
  it("names the browser and the device from what the browser said", () => {
    expect(deviceName("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36")).toBe("Chrome on Android");
    expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1")).toBe("Safari on iPhone");
    expect(deviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0")).toBe("Edge on Windows");
    expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:127.0) Gecko/20100101 Firefox/127.0")).toBe("Firefox on Mac");
    expect(deviceName("Mozilla/5.0 (Linux; Android 13; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36")).toBe("Samsung Internet on Android");
  });
  it("says so when the device is not known", () => {
    expect(deviceName(null)).toBe("Unknown device");
    expect(deviceName("node")).toBe("Unknown device");
  });
  it("shows the city and country, or only what is known", () => {
    expect(placeText({ city: "Pune", country: "IN" })).toBe("Pune, India");
    expect(placeText({ city: null, country: "in" })).toBe("India");
    expect(placeText({ city: "Pune", country: null })).toBe("Pune");
    expect(placeText({ city: null, country: null })).toBe("Unknown location");
    expect(countryName("India")).toBe("India");
  });
});

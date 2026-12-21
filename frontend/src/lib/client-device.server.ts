import { getRequest, getRequestHeader, getRequestIP } from "@tanstack/react-start/server";
import { isRecord } from "./json";

// Sign-in goes website server -> API server, so the API server would only ever see this website. These headers carry the
// visitor's own browser, address and place along, for their "Logged-in devices" list (server/src/auth.js deviceOf).
// The place is what the hosting already knows about the visitor's address; nothing is looked up at another service.
const ascii = (value: unknown, max: number) =>
  (typeof value === "string" ? value : "").normalize("NFKD").replace(/[^\x20-\x7e]/g, "").trim().slice(0, max);
const decoded = (value: string | undefined) => {
  try { return value ? decodeURIComponent(value) : ""; } catch { return value ?? ""; }
};

export function clientDevice(): Record<string, string> {
  try {
    const hosting: unknown = Reflect.get(getRequest(), "cf");
    const place = isRecord(hosting) ? hosting : {};
    const found: Record<string, string> = {
      "X-Client-UA": ascii(getRequestHeader("user-agent"), 400),
      "X-Client-IP": ascii(getRequestHeader("cf-connecting-ip") ?? getRequestIP({ xForwardedFor: true }), 100),
      "X-Client-City": ascii(place["city"] ?? decoded(getRequestHeader("cf-ipcity") ?? getRequestHeader("x-vercel-ip-city")), 100),
      "X-Client-Country": ascii(place["country"] ?? getRequestHeader("cf-ipcountry") ?? getRequestHeader("x-vercel-ip-country"), 100),
    };
    return Object.fromEntries(Object.entries(found).filter(([, value]) => value));
  } catch {
    // Knowing the device is optional and must never stop a sign-in.
    return {};
  }
}

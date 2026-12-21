/** One open sign-in of the signed-in user, as server/src/routes/portal.js GET /sessions returns it. A session the admin opened with Secure Access is never in this list. */
export type Device = {
  id: string; user_agent: string | null; ip: string | null; city: string | null; country: string | null;
  created_at: string; last_seen_at: string; current: boolean;
};

const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, "Edge"], [/OPR\/|Opera/, "Opera"], [/SamsungBrowser\//, "Samsung Internet"], [/UCBrowser\//, "UC Browser"],
  [/Firefox\/|FxiOS\//, "Firefox"], [/Chrome\/|CriOS\//, "Chrome"], [/Safari\//, "Safari"],
];
const SYSTEMS: [RegExp, string][] = [
  [/Android/, "Android"], [/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Windows/, "Windows"], [/CrOS/, "Chromebook"], [/Mac OS X|Macintosh/, "Mac"], [/Linux/, "Linux"],
];
const first = (list: [RegExp, string][], text: string) => list.find(([test]) => test.test(text))?.[1];

/** "Chrome on Android" from what the browser said about itself; a sign-in that named no browser reads as an unknown device. */
export function deviceName(userAgent: string | null | undefined): string {
  const text = userAgent ?? "";
  const browser = first(BROWSERS, text), system = first(SYSTEMS, text);
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? "Unknown device";
}

/** "IN" -> "India"; a full name, or a code the browser does not know, is shown as it came. */
export function countryName(country: string | null | undefined): string {
  const value = (country ?? "").trim();
  if (!/^[A-Za-z]{2}$/.test(value)) return value;
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(value.toUpperCase()) ?? value.toUpperCase();
  } catch {
    return value.toUpperCase();
  }
}

/** "Pune, India", or only what is known. The place is a guess from the internet address, so it can be a nearby city. */
export function placeText(device: Pick<Device, "city" | "country">): string {
  const parts = [(device.city ?? "").trim(), countryName(device.country)].filter(Boolean);
  return parts.length ? parts.join(", ") : "Unknown location";
}

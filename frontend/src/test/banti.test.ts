import { describe, expect, it } from "vitest";
import { BANTI_DEFAULT_URL, bantiSaveBody, creditCostCents, creditRateText, readCreditInr } from "@/lib/banti";

describe("Bantibhaiya Shop: credits to dollars", () => {
  it("cost = credits x ₹ per credit / ₹ for $1", () => {
    expect(creditCostCents(2, 15, 25)).toBe(120); // 2 credits x ₹15 = ₹30, at ₹25 for $1 = $1.20
    expect(creditCostCents(1, 15, 90)).toBe(17);
  });
  it("tells the admin what one credit costs, or what is missing", () => {
    expect(creditRateText(15, 25)).toBe("1 credit = ₹15 = $0.60 (at ₹25 for $1)");
    expect(creditRateText(null, 25)).toMatch(/Enter ₹ per credit/);
    expect(creditRateText(15, 0)).toMatch(/Settings first/);
    expect(creditRateText(15, null)).toMatch(/Settings first/);
  });
  it("₹ per credit must be a number above 0", () => {
    expect(readCreditInr("15")).toBe(15);
    expect(readCreditInr(" 12.5 ")).toBe(12.5);
    for (const bad of ["", "0", "-3", "abc", "100001"]) expect(readCreditInr(bad)).toBeNull();
  });
});

describe("Bantibhaiya Shop: what Save sends", () => {
  const saved = { url: BANTI_DEFAULT_URL, creditInr: 0 };
  it("sends only the keys that were typed, so saved keys are never wiped", () => {
    expect(bantiSaveBody({ url: "", apiKey: "", masterKey: "", creditInr: "" }, { ...saved, creditInr: 15 })).toEqual({ url: BANTI_DEFAULT_URL });
    expect(bantiSaveBody({ url: " https://x.example/api.php ", apiKey: " key ", masterKey: " master ", creditInr: "15" }, saved))
      .toEqual({ url: "https://x.example/api.php", apiKey: "key", masterKey: "master", creditInr: 15 });
  });
  it("refuses a plain http address and a missing or wrong rupee rate", () => {
    expect(bantiSaveBody({ url: "http://x.example", apiKey: "", masterKey: "", creditInr: "15" }, saved)).toMatch(/https/);
    expect(bantiSaveBody({ url: "", apiKey: "", masterKey: "", creditInr: "" }, saved)).toMatch(/Enter ₹ per credit/);
    expect(bantiSaveBody({ url: "", apiKey: "", masterKey: "", creditInr: "0" }, saved)).toMatch(/above 0/);
  });
});

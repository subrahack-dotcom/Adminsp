import { describe, expect, it } from "vitest";
import { apiKeyBoxes, botLoadSource, keyStatus } from "@/lib/bot-load-source";

describe("where a bot's Load Products reads from", () => {
  it("uses the Real Admin Shop when its token is set", () => {
    expect(botLoadSource({ api_auto: true, direct_on: true })).toBe("real");
  });
  it("uses this shop (with its margins) when only the Shop Collection API key is set", () => {
    expect(botLoadSource({ api_auto: false, direct_on: false })).toBe("shop");
  });
  it("loads nothing when neither key is set", () => {
    expect(botLoadSource({ api_auto: true, direct_on: false })).toBeNull();
  });
});

describe("which API key boxes a bot owner sees (only one key at a time)", () => {
  it("shows only Shop Collection while the admin has not opened the Real Admin Shop", () => {
    expect(apiKeyBoxes({ api_auto: true, direct_allowed: false, direct_on: false })).toEqual({ shop: true, real: "hidden" });
    expect(apiKeyBoxes({ api_auto: false, direct_allowed: false, direct_on: false })).toEqual({ shop: true, real: "hidden" });
  });
  it("shows only the Real Admin Shop once it is opened and no Shop Collection key is saved", () => {
    expect(apiKeyBoxes({ api_auto: true, direct_allowed: true, direct_on: false })).toEqual({ shop: false, real: "open" });
    expect(apiKeyBoxes({ api_auto: true, direct_allowed: true, direct_on: true })).toEqual({ shop: false, real: "open" });
  });
  it("shows both but locks the Real Admin Shop while a Shop Collection key is saved", () => {
    expect(apiKeyBoxes({ api_auto: false, direct_allowed: true, direct_on: false })).toEqual({ shop: true, real: "locked" });
  });
});

describe("whose wallet a saved Shop Collection API key charges", () => {
  it("names the other account when the key is not the bot owner's", () => {
    expect(keyStatus({ api_payer: "user_b", api_problem: "" })).toMatch(/belongs to user_b.*charged to that account's wallet/);
  });
  it("says the bot owner's own wallet pays with their own key", () => {
    expect(keyStatus({ api_payer: "", api_problem: "" })).toMatch(/charged to your wallet/);
  });
  it("shows why a key does not work instead of saying it is set", () => {
    const text = keyStatus({ api_payer: "", api_problem: "This key has expired." });
    expect(text).toMatch(/This key has expired\./); expect(text).not.toMatch(/✅/);
  });
});

import { describe, expect, it } from "vitest";
import { botTag, leftText, priceText, rupee } from "@/components/hosting/shared";
import { adminBotState } from "@/components/admin/more";
import { noEmoji } from "@/components/hosting/emoji";

describe("hosted bot card", () => {
  const now = new Date("2026-12-14T00:00:00Z").getTime();
  const bot = { running: true, token_problem: false, expires_at: "2026-12-15T00:00:00Z" };
  it("shows PLAN ENDED once the paid time ends, even if the bot was running", () => {
    expect(botTag({ ...bot, expires_at: "2026-12-13T23:59:00Z" }, now)).toEqual({ text: "Plan ended", kind: "r" });
  });
  it("shows RUNNING only after the bot has reported in, STARTING… before that", () => {
    expect(botTag(bot, now).text).toBe("Running");
    expect(botTag({ ...bot, running: false }, now)).toEqual({ text: "Starting…", kind: "p" });
  });
  it("asks for a new token before anything else", () => {
    expect(botTag({ ...bot, token_problem: true }, now).text).toBe("Change token");
  });
  it("shows OFF BY ADMIN before anything else while the admin keeps the bot off", () => {
    expect(botTag({ ...bot, admin_off: true, token_problem: true }, now)).toEqual({ text: "Off by admin", kind: "r" });
    expect(botTag({ ...bot, admin_off: false }, now).text).toBe("Running");
  });
  it("tells the admin why a bot is off: plan ended, owner banned, then the admin's own switch", () => {
    expect(adminBotState({ ...bot, expires_at: "2026-12-13T00:00:00Z", owner_banned: true }, now)).toBe("Expired");
    expect(adminBotState({ ...bot, running: false, owner_banned: true, admin_off: true }, now)).toBe("Off: owner is banned");
    expect(adminBotState({ ...bot, running: false, admin_off: true }, now)).toBe("Off: switched off by admin");
    expect(adminBotState(bot, now)).toBe("Running");
    expect(adminBotState({ ...bot, running: false }, now)).toBe("Stopped");
  });
  it("counts the time left in days and hours, then hours and minutes, then minutes", () => {
    expect(leftText(24 * 86400 + 8 * 3600 + 120)).toBe("24d 8h left");
    expect(leftText(5 * 3600 + 12 * 60)).toBe("5h 12m left");
    expect(leftText(40 * 60 + 5)).toBe("40m left");
    expect(leftText(0)).toBe("ended");
  });
});
describe("bot shop money", () => {
  it("shows rupees with Indian grouping and no needless zeros", () => {
    expect(rupee(2.5)).toBe("₹2.5");
    expect(rupee(123456.789)).toBe("₹1,23,456.79");
    expect(rupee(null)).toBe("₹0");
  });
  it("leaves an unset price empty in its input", () => {
    expect(priceText(0)).toBe("");
    expect(priceText(79.5)).toBe("79.5");
  });
  it("drops emoji where an icon cannot be shown", () => {
    expect(noEmoji("📊 Sales")).toBe("Sales");
  });
});

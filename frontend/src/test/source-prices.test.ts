import { describe, expect, it } from "vitest";
import { cleanPick, fieldName, loadBody, priceText, TARGETS, withPick, type PriceField } from "@/lib/source-prices";

const fields: PriceField[] = [{ id: "price_usd", unit: "usd" }, { id: "price_user", unit: "inr" }, { id: "price_pro_credit", unit: "credit" }];

describe("supplier price picker", () => {
  it("offers the five roles the server prices", () => {
    expect(TARGETS.map((t) => t.id)).toEqual(["user", "reseller", "pro", "bot", "bot_reseller"]);
    expect(TARGETS.map((t) => t.name)).toEqual(["User Price", "Reseller Price", "Pro Reseller Price", "Bot Default User Price", "Bot Default Reseller Price"]);
  });
  it("shows each price in its own unit: dollars, rupees or credits", () => {
    expect(priceText({ id: "price_usd", unit: "usd" }, 2)).toBe("$2.00");
    expect(priceText({ id: "price_user", unit: "inr" }, 180)).toBe("₹180");
    expect(priceText({ id: "price_user", unit: "inr" }, 150.5)).toBe("₹150.5");
    expect(priceText({ id: "price_pro_credit", unit: "credit" }, 1)).toBe("1 credit");
    expect(priceText({ id: "price_pro_credit", unit: "credit" }, 2.5)).toBe("2.5 credits");
    expect(fieldName({ id: "price_pro_credit", unit: "credit" })).toBe("Pro price (credits)");
    expect(fieldName({ id: "some_new_price", unit: "inr" })).toBe("some new price");
  });
  it("keeps only choices for a known role and a price the supplier sends", () => {
    expect(cleanPick({ user: "price_user", pro: "gone", admin: "price_usd", bot: 5 }, fields)).toEqual({ user: "price_user" });
    expect(cleanPick(null, fields)).toEqual({});
  });
  it("a Load carries the choice only when it changed; clearing a role sends it without that role", () => {
    const saved = { user: "price_user" };
    expect(loadBody(["A"], saved, saved)).toEqual({ names: ["A"] });
    expect(loadBody(["A"], withPick(saved, "bot", "price_usd"), saved)).toEqual({ names: ["A"], pick: { user: "price_user", bot: "price_usd" } });
    expect(loadBody(["A"], withPick(saved, "user", ""), saved)).toEqual({ names: ["A"], pick: {} });
  });
});

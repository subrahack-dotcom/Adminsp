import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/admin-auth.functions", () => ({ portalApi: vi.fn(), adminApi: vi.fn(), lockAdmin: vi.fn(), openSecureAccess: vi.fn(), closeSecureAccess: vi.fn() }));
import { balanceLimit } from "@/components/user-subsellers";
import { rateInUse, rateProblem, subCreditCents, subGateway, takeBackLimit } from "@/lib/sub-payment";

describe("Sub-seller starting balance", () => {
  it("can never be taken back: only what is above the first $10 can", () => {
    expect(takeBackLimit("1000", "1000")).toBe(0);
    expect(takeBackLimit("2500", "1000")).toBe(1500);
    expect(takeBackLimit("400", "1000")).toBe(0);
    expect(balanceLimit("take", "628", "2500", "1000")).toBe(1500);
    expect(balanceLimit("give", "628", "2500", "1000")).toBe(628);
  });
});

describe("Sub-seller payments go to the seller's own gateway", () => {
  it("uses PanelPay normally and FamGateway only when the admin switched it on for that seller", () => {
    expect(subGateway({ gateway: "panelpay" })).toBe("panelpay");
    expect(subGateway({})).toBe("panelpay");
    expect(subGateway({ gateway: "famgateway" })).toBe("famgateway");
  });
  it("charges the admin's rate until the admin lets the seller set their own", () => {
    expect(rateInUse(false, "90", 25)).toBe(25);
    expect(rateInUse(false, "", 25)).toBe(25);
    expect(rateInUse(true, "90", 25)).toBe(90);
    expect(rateInUse(true, "", 25)).toBe(25);
    expect(rateInUse(false, "90", 0)).toBe(0);
  });
  it("works like the shop's Add Funds: pay $1 (100 rupees) and get $4 at 25 rupees for $1", () => {
    expect(subCreditCents(1, 25)).toBe(400);
    expect(subCreditCents(3, 25)).toBe(1200);
    expect(subCreditCents(10, 25)).toBe(4000);
    expect(subCreditCents(1, 0)).toBe(0);
  });
  it("accepts only a real rupee rate", () => {
    expect(rateProblem("90")).toBeNull();
    expect(rateProblem("")).toBeNull();
    expect(rateProblem("0")).toBe("Enter the rupees for $1 as a number, like 90");
    expect(rateProblem("abc")).toBe("Enter the rupees for $1 as a number, like 90");
  });
});

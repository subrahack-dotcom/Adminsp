import { describe, expect, it } from "vitest";
import { paymentGateway, paymentKeys } from "@/lib/bot-payment";

describe("which payment gateway a bot owner sees", () => {
  it("shows PanelPay normally", () => {
    expect(paymentGateway({})).toBe("panelpay");
    expect(paymentGateway({ famgateway: false })).toBe("panelpay");
    expect(paymentKeys("panelpay")).not.toContain("famgateway_api_key");
  });
  it("shows only FamGateway once the admin switched it on for that bot", () => {
    expect(paymentGateway({ famgateway: true })).toBe("famgateway");
    expect(paymentKeys("famgateway")).toEqual(["famgateway_api_key"]);
  });
});

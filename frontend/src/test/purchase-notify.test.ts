import { describe, expect, it } from "vitest";
import { buttonText, buttonsProblem, notifyPreview, notifyProblem, tidyButtons, type NotifyConfig } from "@/lib/purchase-notify";

const base: NotifyConfig = { broadcast_on: false, group_on: false, text: "{name} bought {product}", group_chat: "", group_topic: "", buttons: [] };

describe("purchase notifications form", () => {
  it("can be saved switched off, and with one or two complete buttons", () => {
    expect(notifyProblem(base)).toBeNull();
    expect(notifyProblem({ ...base, broadcast_on: true, buttons: [{ label: "Buy", kind: "bot", value: "" }, { label: "Support", kind: "dm", value: "@raj_help" }] })).toBeNull();
  });
  it("allows at most two buttons", () => {
    const b = { label: "Buy", kind: "bot" as const, value: "" };
    expect(notifyProblem({ ...base, buttons: [b, b, b] })).toBe("At most 2 buttons");
  });
  it("needs a message before either kind is switched on, and a Group ID before the group kind", () => {
    expect(notifyProblem({ ...base, broadcast_on: true, text: " " })).toBe("Write the purchase message first");
    expect(notifyProblem({ ...base, group_on: true })).toBe("Enter the Group ID first");
    expect(notifyProblem({ ...base, group_on: true, group_chat: "-1001234567890", group_topic: "77" })).toBeNull();
    expect(notifyProblem({ ...base, group_chat: "my group" })).toMatch(/Group ID/);
  });
  it("needs a username for a DM button and an https link for a custom link", () => {
    expect(notifyProblem({ ...base, buttons: [{ label: "Chat", kind: "dm", value: "" }] })).toMatch(/username/);
    expect(notifyProblem({ ...base, buttons: [{ label: "Site", kind: "link", value: "http://example.com" }] })).toMatch(/https/);
    expect(notifyProblem({ ...base, buttons: [{ label: "Site", kind: "link", value: "https://example.com" }] })).toBeNull();
  });
  it("gives a broadcast the same button rules: at most two, each complete", () => {
    const b = { label: "Buy", kind: "bot" as const, value: "" };
    expect(buttonsProblem([])).toBeNull();
    expect(buttonsProblem([b, { label: "Channel", kind: "link", value: "https://t.me/raj_channel" }])).toBeNull();
    expect(buttonsProblem([b, b, b])).toBe("At most 2 buttons");
    expect(buttonsProblem([{ label: " ", kind: "bot", value: "" }])).toBe("Give every button a name");
    expect(tidyButtons([{ label: " Buy ", kind: "bot", value: "left over" }, { label: "Chat", kind: "dm", value: " @raj_help " }])).toEqual([{ label: "Buy", kind: "bot", value: "" }, { label: "Chat", kind: "dm", value: "@raj_help" }]);
  });
  it("previews the message with a sample buyer and leaves unknown words as typed", () => {
    expect(notifyPreview("{name} bought {product} ({plan}) for {price} at {shop} {x}", "Raj Keys")).toBe("Rahul bought Sample Product (7 Days) for ₹199.00 at Raj Keys {x}");
    expect(notifyPreview("{masked_key} | {time}", "Raj Keys")).toBe("**********************D35 | 2026-12-15 17:24:54");
  });
  it("sends a button's colour only when one was chosen, and marks a yellow button with a yellow dot", () => {
    expect(tidyButtons([{ label: " Buy ", kind: "bot", value: "", color: "red" }, { label: "Chat", kind: "dm", value: "@raj_help" }])).toEqual([{ label: "Buy", kind: "bot", value: "", color: "red" }, { label: "Chat", kind: "dm", value: "@raj_help" }]);
    expect(buttonText({ label: "Buy", kind: "bot", value: "", color: "yellow" })).toBe("🟡 Buy");
    expect(buttonText({ label: "Buy", kind: "bot", value: "", color: "green" })).toBe("Buy");
  });
});

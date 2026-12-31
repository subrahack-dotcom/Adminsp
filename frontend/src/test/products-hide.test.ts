import { expect, it } from "vitest";
import { pickedBody, productsQuery } from "@/lib/products";

// Owner's rule (2026-12-31): products can be hidden from the shop. "Select all" on the Hidden tab must never reach a product that is on sale.
it("Hidden tab: asks for and acts on the hidden products only", () => {
  expect(productsQuery("", 1, "hidden")).toEqual({ q: "", page: "1", limit: "20", hidden: "yes" });
  expect(pickedBody("all", " vpn ", "hidden")).toEqual({ all: true, q: "vpn", hidden: true });
  expect(pickedBody(["p1"], "", "hidden")).toEqual({ ids: ["p1"] });
  expect(pickedBody("all", "", "upstream")).toEqual({ all: true, q: "", source: "upstream" });
});

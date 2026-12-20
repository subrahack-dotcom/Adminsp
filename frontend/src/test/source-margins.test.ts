import { describe, expect, it, vi } from "vitest";
import { APPLY_MARGINS_PATH, bulkDeleteBody, clearMarginsBody, marginDraft, readMarginDraft, saveMarginAndApply } from "@/lib/source-margins";

describe("saving a Parent shop margin", () => {
  it("applies the saved margin to prices right after saving", async () => {
    const calls: string[] = [];
    const sent: unknown[] = [];
    const call = vi.fn(async (method: string, path: string, options?: { body?: unknown }) => { calls.push(`${method} ${path}`); sent.push(options); return { updated: 7 }; });
    const updated = await saveMarginAndApply(call, "/sources/upstream", { markupFixed: 5 });
    expect(calls).toEqual(["PUT /sources/upstream", `POST ${APPLY_MARGINS_PATH}`]);
    expect(sent[0]).toEqual({ body: { markupFixed: 5 } });
    expect(updated).toBe(7);
  });

  it("does not touch prices when the save itself fails", async () => {
    const call = vi.fn(async () => { throw new Error("Not allowed"); });
    await expect(saveMarginAndApply(call, "/sources/upstream", {})).rejects.toThrow("Not allowed");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("says the margin was saved when only the price update fails", async () => {
    const call = vi.fn(async (method: string) => { if (method === "POST") throw new Error("boom"); return {}; });
    await expect(saveMarginAndApply(call, "/sources/upstream", {})).rejects.toThrow(/Margin saved, but prices were not updated/);
  });
});

describe("three margins per plan", () => {
  it("starts reseller and pro boxes from the user's margin until they are saved", () => {
    expect(marginDraft({ pct: 50, fixed: 1 })).toEqual({ user: { pct: "50", fixed: "1" }, reseller: { pct: "50", fixed: "1" }, pro: { pct: "50", fixed: "1" } });
    expect(marginDraft({ pct: 50, fixed: 1, reseller: { pct: 30, fixed: 0 }, pro: { pct: 10, fixed: 0.5 } }).pro).toEqual({ pct: "10", fixed: "0.5" });
  });
  it("sends a margin for all three roles and refuses an empty or out-of-range box", () => {
    const draft = { user: { pct: "50", fixed: "1" }, reseller: { pct: "30", fixed: "0" }, pro: { pct: "10", fixed: "0.5" } };
    expect(readMarginDraft(draft)).toEqual({ pct: 50, fixed: 1, reseller: { pct: 30, fixed: 0 }, pro: { pct: 10, fixed: 0.5 } });
    expect(readMarginDraft({ ...draft, pro: { pct: "", fixed: "0" } })).toBeNull();
    expect(readMarginDraft({ ...draft, reseller: { pct: "1001", fixed: "0" } })).toBeNull();
    expect(readMarginDraft({ ...draft, user: { pct: "abc", fixed: "0" } })).toBeNull();
  });
  it("removes the ticked individual margins, or all of them", () => {
    expect(clearMarginsBody(["a", "b"])).toEqual({ ids: ["a", "b"] });
    expect(clearMarginsBody("all")).toEqual({});
  });
  it("deletes the ticked products, or everything the search shows", () => {
    expect(bulkDeleteBody(["a"], "net")).toEqual({ ids: ["a"] });
    expect(bulkDeleteBody("all", " net ")).toEqual({ all: true, q: "net" });
  });
});

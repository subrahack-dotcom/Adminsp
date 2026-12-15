import { describe, expect, it, vi } from "vitest";
import { APPLY_MARGINS_PATH, saveMarginAndApply } from "@/lib/source-margins";

describe("saving a Parent shop margin", () => {
  it("applies the saved margin to prices right after saving", async () => {
    const calls: string[] = [];
    const call = vi.fn(async (method: string, path: string, _options?: { body?: unknown }) => { calls.push(`${method} ${path}`); return { updated: 7 }; });
    const updated = await saveMarginAndApply(call as never, "/sources/upstream", { markupFixed: 5 });
    expect(calls).toEqual(["PUT /sources/upstream", `POST ${APPLY_MARGINS_PATH}`]);
    expect(call.mock.calls[0]?.[2]).toEqual({ body: { markupFixed: 5 } });
    expect(updated).toBe(7);
  });

  it("does not touch prices when the save itself fails", async () => {
    const call = vi.fn(async () => { throw new Error("Not allowed"); });
    await expect(saveMarginAndApply(call as never, "/sources/upstream", {})).rejects.toThrow("Not allowed");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("says the margin was saved when only the price update fails", async () => {
    const call = vi.fn(async (method: string) => { if (method === "POST") throw new Error("boom"); return {}; });
    await expect(saveMarginAndApply(call as never, "/sources/upstream", {})).rejects.toThrow(/Margin saved, but prices were not updated/);
  });
});

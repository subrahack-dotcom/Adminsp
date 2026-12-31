import { describe, expect, it } from "vitest";
import { freshDates, narrowed, readSample } from "@/lib/sample.server";

describe("sample view", () => {
  it("never saves", async () => {
    expect(await readSample({ view: "admin", method: "POST", path: "/users" })).toMatchObject({ ok: false, status: 409 });
  });
  it("keeps today's sales on today", () => {
    expect(freshDates('"2026-01-01T10:00:00.000Z" "2026-01-01 09:00:00"', "2026-01-01T12:00:00.000Z", Date.parse("2026-01-03T12:00:00.000Z"))).toBe('"2026-01-03T10:00:00.000Z" "2026-01-03 09:00:00"');
  });
  it("answers a list's search and status filter", () => {
    const list = { total: 2, data: [{ name: "Asha", status: "pending" }, { name: "Kabir", status: "approved" }] };
    expect(narrowed(list, { q: "asha" })).toEqual({ total: 1, data: [list.data[0]] });
    expect(narrowed(list, { status: "approved" })).toEqual({ total: 1, data: [list.data[1]] });
  });
});

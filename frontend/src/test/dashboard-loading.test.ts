import { describe, expect, it, vi } from "vitest";
import { readDashboard } from "@/lib/dashboard-loading";

describe("dashboard request recovery", () => {
  it("returns the first successful read without repeating it", async () => {
    const read = vi.fn().mockResolvedValue({ title: "Super Admin" });
    await expect(readDashboard(read)).resolves.toEqual({ title: "Super Admin" });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("recovers from one failed network request", async () => {
    const read = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ title: "Super Admin" });
    await expect(readDashboard(read)).resolves.toEqual({ title: "Super Admin" });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("stops after two interrupted reads so the error screen can offer recovery", async () => {
    const failure = new TypeError("Failed to fetch");
    const read = vi.fn().mockRejectedValue(failure);
    await expect(readDashboard(read)).rejects.toBe(failure);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not retry a missing-session redirect or a server failure", async () => {
    for (const failure of [{ to: "/", isSerializedRedirect: true }, new Error("Unauthorized")]) {
      const read = vi.fn().mockRejectedValue(failure);
      await expect(readDashboard(read)).rejects.toBe(failure);
      expect(read).toHaveBeenCalledTimes(1);
    }
  });
});
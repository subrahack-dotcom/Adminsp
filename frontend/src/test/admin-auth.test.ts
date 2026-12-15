import { describe, expect, it } from "vitest";
import { credentialsMatch } from "@/lib/admin-auth.server";

describe("Shared admin login", () => {
  it("accepts the admin username with the exact configured password", () => {
    expect(credentialsMatch("admin", "correct-password", "correct-password")).toBe(true);
  });

  it("rejects another username even when the password is correct", () => {
    expect(credentialsMatch("another-user", "correct-password", "correct-password")).toBe(false);
  });

  it("rejects an incorrect password", () => {
    expect(credentialsMatch("admin", "wrong-password", "correct-password")).toBe(false);
  });
});

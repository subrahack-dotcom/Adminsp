import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), role: "admin", settings: undefined as unknown }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, role: mocks.role }),
  useAdminQuery: () => ({ data: mocks.settings }),
  useAction: () => ({ busy: false, run: async (job: () => Promise<unknown>) => job() }),
}));
vi.mock("@/components/admin/users", () => ({ Confirm: () => null }));
import { AutoLoadHomeCard } from "@/components/admin/more";

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.role = "admin"; });

describe("Admin home: the 30-minute auto load button", () => {
  it("turns the auto load off when it is on", async () => {
    mocks.settings = { auto_load_on: true };
    render(<AutoLoadHomeCard />);
    expect(screen.getByText("ON")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "TURN OFF AUTO LOAD" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("PUT", "/settings", { body: { auto_load_on: false } }));
  });
  it("turns it on again when it is off", async () => {
    mocks.settings = { auto_load_on: false };
    render(<AutoLoadHomeCard />);
    expect(screen.getByText("OFF")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "TURN ON AUTO LOAD" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("PUT", "/settings", { body: { auto_load_on: true } }));
  });
  it("is hidden from managers and on a server that does not know the switch", () => {
    mocks.settings = { shop_name: "Admin Shops" };
    expect(render(<AutoLoadHomeCard />).container.innerHTML).toBe("");
    mocks.settings = { auto_load_on: true }; mocks.role = "manager";
    expect(render(<AutoLoadHomeCard />).container.innerHTML).toBe("");
  });
});

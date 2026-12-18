import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), openModal: vi.fn(), closeModal: vi.fn(), refetch: vi.fn(), info: null as unknown }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, openModal: mocks.openModal, closeModal: mocks.closeModal }),
  useAdminQuery: (path: string) => (path === "/sources/banti" ? { data: mocks.info, error: null, dataUpdatedAt: 0, refetch: mocks.refetch } : { data: undefined, error: null, isLoading: false, refetch: vi.fn() }),
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Ei: () => null, Pager: () => null, money: (cents: string) => `$${(Number(cents) / 100).toFixed(2)}`,
}));
vi.mock("@/components/admin/users", () => ({ Confirm: () => null }));
import { BantiShopCard } from "@/components/admin/banti-shop";
import { ParentLoadBox } from "@/components/admin/parent-load";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const info = (extra = {}) => ({ url: "https://bantibhaiya.to/api/reseller_v1.php", connected: false, apiKeyMask: "", masterKeyMask: "", creditInr: 0, inrPerUsd: 25, markupPct: 0, markupFixed: 0,
  markupTiers: {}, individualMargins: 0, plans: 0, durations: [], durationMargins: {}, ...extra });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("Admin: Bantibhaiya Shop card", () => {
  it("saves the keys, the rupee rate and the three margins, then applies them", async () => {
    mocks.info = info();
    mocks.call.mockResolvedValue({ updated: 0 });
    render(<BantiShopCard />);
    expect(screen.getByText("NOT CONNECTED")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Test connection/ }) as HTMLButtonElement).disabled).toBe(true);
    type("Bantibhaiya API key", "my-api-key"); type("Bantibhaiya master key", "my-master"); type("Rupees per credit", "15");
    expect(screen.getByText(/1 credit = ₹15 = \$0\.60/)).toBeTruthy();
    type("Margin percent", "10"); type("Reseller margin percent", "5"); type("Pro Reseller fixed margin", "0.1");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("Bantibhaiya Shop saved. Updated 0 plan prices.", "ok"));
    expect(mocks.call).toHaveBeenNthCalledWith(1, "PUT", "/sources/banti", { body: { url: "https://bantibhaiya.to/api/reseller_v1.php", apiKey: "my-api-key", masterKey: "my-master", creditInr: 15,
      markupPct: 10, markupFixed: 0, markupTiers: { reseller: { pct: 5, fixed: 0 }, pro: { pct: 0, fixed: 0.1 } } } });
    expect(mocks.call).toHaveBeenNthCalledWith(2, "POST", "/sources/banti/apply-margins");
  });
  it("does not save without a rupee rate", async () => {
    mocks.info = info();
    render(<BantiShopCard />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("Enter ₹ per credit, for example 15", "bad"));
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it("shows only the end of saved keys and tests the connection", async () => {
    mocks.info = info({ connected: true, apiKeyMask: "••••7890", masterKeyMask: "••••efgh", creditInr: 15, plans: 4 });
    mocks.call.mockResolvedValue({ ok: true, products: 12 });
    render(<BantiShopCard />);
    expect(screen.getByText("CONNECTED · 4 PLANS")).toBeTruthy();
    expect((screen.getByLabelText("Bantibhaiya API key") as HTMLInputElement).placeholder).toBe("Saved ••••7890 — type to replace");
    expect((screen.getByLabelText("Bantibhaiya API key") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: /Test connection/ }));
    await waitFor(() => expect(screen.getByText("Connected. The shop answered with 12 products.")).toBeTruthy());
    expect(mocks.call).toHaveBeenCalledWith("POST", "/sources/banti/test");
  });
  it("Load products reads and loads from Bantibhaiya Shop, not the parent shop", async () => {
    mocks.call.mockImplementation(async (method: string) => (method === "GET" ? { products: [{ name: "Alpha", plans: 2, loaded: false, off: false }] } : { created: 2, updated: 0, total: 1 }));
    render(<ParentLoadBox base="/sources/banti" shop="Bantibhaiya Shop" onDone={() => {}} />);
    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
    expect(mocks.call).toHaveBeenCalledWith("GET", "/sources/banti/catalog");
    fireEvent.click(screen.getByRole("checkbox", { name: "Alpha" }));
    fireEvent.click(screen.getByRole("button", { name: "LOAD 1 PRODUCT" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenCalledWith("POST", "/sources/banti/sync", { body: { names: ["Alpha"] } });
  });
});

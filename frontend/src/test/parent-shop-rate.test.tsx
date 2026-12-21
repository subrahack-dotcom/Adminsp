import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), openModal: vi.fn(), refetch: vi.fn(), info: null as unknown }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, openModal: mocks.openModal, closeModal: vi.fn(), go: vi.fn() }),
  useAdminQuery: (path: string) => (path === "/sources/upstream" ? { data: mocks.info, error: null, dataUpdatedAt: 0, refetch: mocks.refetch } : { data: undefined, error: null, isLoading: false, refetch: vi.fn() }),
  useAction: () => ({ busy: false, run: vi.fn() }), useSwitches: () => ({ bind: () => ({}), changed: 0 }), sendTogether: vi.fn(), amountInput: (v: string) => v,
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Ei: () => null, Pager: () => null, ListState: () => null, PageHead: () => null, SaveSwitches: () => null, Toggle: () => null, money: (cents: string) => `$${(Number(cents) / 100).toFixed(2)}`,
}));
vi.mock("@/components/admin/users", () => ({ Confirm: () => null, PricesModal: () => null }));
import { ParentShopCard } from "@/components/admin/products";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const info = (extra = {}) => ({ url: "https://parent.example/api/v1", connected: true, usdInr: 0, inrPerUsd: 1, markupPct: 0, markupFixed: 0, markupTiers: {}, individualMargins: 0, plans: 0, durations: [], durationMargins: {}, ...extra });
const rateBox = () => screen.getByLabelText<HTMLInputElement>("Rupees for one parent shop dollar");

describe("Admin: Parent shop card, ₹ for $1 at the parent shop", () => {
  it("saves the typed rate with the rest of the card", async () => {
    mocks.info = info();
    mocks.call.mockResolvedValue({ updated: 0 });
    render(<ParentShopCard />);
    fireEvent.change(rateBox(), { target: { value: "25" } });
    // Owner's example: the parent's $1 is ₹25; in a shop where $1 is ₹1 that is $25.
    expect(screen.getByText(/\$1 at the parent shop = ₹25 = \$25\.00 in your shop/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("Parent shop saved. Updated 0 plan prices.", "ok"));
    expect(mocks.call).toHaveBeenNthCalledWith(1, "PUT", "/sources/upstream", { body: expect.objectContaining({ usdInr: 25 }) });
  });
  it("refuses a rate that is not a number above 0", async () => {
    mocks.info = info();
    render(<ParentShopCard />);
    fireEvent.change(rateBox(), { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("₹ for $1 must be a number above 0", "bad"));
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it("shows the saved rate and never sends it to a server that does not know it", async () => {
    mocks.info = info({ usdInr: 25 });
    render(<ParentShopCard />);
    expect(rateBox().value).toBe("25");
    cleanup();
    const { usdInr: _old, ...older } = info();
    mocks.info = older;
    mocks.call.mockResolvedValue({ updated: 0 });
    render(<ParentShopCard />);
    expect(rateBox().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(mocks.call.mock.calls[0]?.[2]?.body).not.toHaveProperty("usdInr");
  });
});

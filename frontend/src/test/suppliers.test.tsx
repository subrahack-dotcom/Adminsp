import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), closeModal: vi.fn(), go: vi.fn(), info: {} as Record<string, unknown> }));
vi.mock("@/components/admin/core", () => ({
  ApiError: class extends Error { status = 0; },
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, openModal: vi.fn(), closeModal: mocks.closeModal, go: mocks.go }),
  useAdminQuery: (path: string) => ({ data: mocks.info[path], error: null }),
  useAction: () => ({ busy: false, run: async (job: () => Promise<unknown>) => job() }),
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ListState: () => null, PageHead: () => null, money: (cents: number) => `$${(cents / 100).toFixed(2)}`,
}));
vi.mock("@/components/admin/more", () => ({ AutoLoadHomeCard: () => null }));
vi.mock("@/components/admin/pricing", () => ({ usePricing: () => ({}) }));
import { LoadBox } from "@/components/admin/load-box";
import { BantiShopCard, ParentShopCard } from "@/components/admin/suppliers";

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.info = {}; });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("Load from a supplier", () => {
  const products = [
    { name: "Alpha", plans: 2, loaded: true, off: false, up: 1, changes: [{ label: "7 Days", from: 120, to: 150 }] },
    { name: "Beta", plans: 1, loaded: false, off: false },
  ];
  it("ticks nothing by itself and sends only the chosen names, never a price or a margin", async () => {
    mocks.call.mockImplementation(async (method: string) => (method === "GET" ? { products } : { created: 1, updated: 0, total: 1 }));
    render(<LoadBox base="/sources/banti" shop="Bantibhaiya Shop" />);
    await screen.findByText("Beta");
    expect(screen.getByText("7 Days: $1.20 → $1.50")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Choose products" }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Beta" }));
    fireEvent.click(screen.getByRole("button", { name: "Load 1 product" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenCalledWith("POST", "/sources/banti/sync", { body: { names: ["Beta"] } });
  });
  it("Select all takes only the products on show", async () => {
    mocks.call.mockImplementation(async (method: string) => (method === "GET" ? { products } : { created: 0, updated: 2, total: 2 }));
    render(<LoadBox base="/sources/upstream" shop="Parent shop" />);
    await screen.findByText("Beta");
    fireEvent.click(screen.getByRole("button", { name: "Price changed (1)" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Load 1 product" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenCalledWith("POST", "/sources/upstream/sync", { body: { names: ["Alpha"] } });
  });
  it("opens Pricing when the loaded products still wait for a margin", async () => {
    mocks.call.mockImplementation(async (method: string) => (method === "GET" ? { products } : { created: 1, updated: 0, total: 1, waiting: 1 }));
    render(<LoadBox base="/sources/upstream" shop="Parent shop" />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Beta" }));
    fireEvent.click(screen.getByRole("button", { name: "Load 1 product" }));
    await waitFor(() => expect(mocks.go).toHaveBeenCalledWith("a-price"));
  });
});

describe("Supplier connections", () => {
  it("saves Bantibhaiya's keys and rupee rate, without any margin", async () => {
    mocks.info = { "/sources/banti": { url: "https://bantibhaiya.to/api/reseller_v1.php", connected: false, apiKeyMask: "", masterKeyMask: "", creditInr: 0, inrPerUsd: 25, plans: 0 } };
    render(<BantiShopCard />);
    type("Bantibhaiya API key", "my-api-key"); type("Bantibhaiya master key", "my-master"); type("Rupees per credit", "15");
    expect(screen.getByText(/1 credit = ₹15 = \$0\.60/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save connection" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("PUT", "/sources/banti", { body: { url: "https://bantibhaiya.to/api/reseller_v1.php", apiKey: "my-api-key", masterKey: "my-master", creditInr: 15 } }));
  });
  it("refuses a parent shop rate that is not a number above 0", () => {
    mocks.info = { "/sources/upstream": { url: "https://parent.example/api/v1", connected: true, usdInr: 25, inrPerUsd: 1, plans: 3 } };
    render(<ParentShopCard />);
    type("Rupees for one parent shop dollar", "abc");
    fireEvent.click(screen.getByRole("button", { name: "Save connection" }));
    expect(mocks.toast).toHaveBeenCalledWith("₹ for $1 must be a number above 0", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
  });
});

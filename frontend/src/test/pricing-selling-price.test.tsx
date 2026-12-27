import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), closeModal: vi.fn(), opened: [] as ReactElement[], info: {} as Record<string, unknown> }));
vi.mock("@/components/admin/core", () => ({
  ApiError: class extends Error { status = 0; },
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, openModal: (el: ReactElement) => mocks.opened.push(el), closeModal: mocks.closeModal, go: vi.fn() }),
  useAdminQuery: (path: string) => ({ data: mocks.info[path], error: null }),
  useAction: () => ({ busy: false, run: async (job: () => Promise<unknown>) => job() }),
  useSettled: (value: string) => value,
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ListState: () => null, PageHead: () => null, Pager: () => null, when: () => "", money: (cents: number) => `$${(cents / 100).toFixed(2)}`,
}));
vi.mock("@/components/admin/users", () => ({ Confirm: () => null }));
import { PricingPage } from "@/components/admin/pricing";

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.opened = []; mocks.info = {}; });

const pct = { kind: "pct", value: 10 };
function openPlan() {
  mocks.info = {
    "/margins": { default: { user: pct, reseller: pct, pro: pct, bot: pct, bot_reseller: pct }, suggested: null, inrPerUsd: 25, plans: 1, products: 1, productMargins: 0, planMargins: 0, awaiting: 0, autoLoad: { on: false, lastRun: null, note: "" } },
    "/margins/products": { total: 1, data: [{ id: "p1", name: "Alpha", source: "upstream", active: true, disabled: false, awaiting_margin: false, margins: null,
      plans: [{ id: "pl1", label: "7 Days", cost_cents: 200, margins: null, prices: { user: 220, reseller: 220, pro: 220, bot: 5500, bot_reseller: 5500 } }] }] },
  };
  mocks.call.mockResolvedValue({ plans: 1, changed: 1, up: 1, down: 0, dry: false });
  render(<PricingPage />);
  fireEvent.click(screen.getByRole("button", { name: "Margin for Alpha 7 Days" }));
  cleanup();
  const modal = mocks.opened[0];
  if (!modal) throw new Error("The margin window did not open");
  render(modal);
}
const box = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const type = (label: string, value: string) => fireEvent.change(box(label), { target: { value } });

describe("Selling price box beside a plan's margin", () => {
  it("a typed selling price fills the margin in and is what gets saved", async () => {
    openPlan();
    // Costs $2.00; the price the default 10% makes is only a hint until something is typed.
    expect(box("User selling price").placeholder).toBe("2.20");
    type("User selling price", "2.50");
    expect(box("User margin").value).toBe("0.5");
    fireEvent.click(screen.getByRole("button", { name: "Save margin" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenCalledWith("PUT", "/margins/plans/pl1", { body: { margins: { user: { kind: "fixed", value: 0.5 } } } });
  });
  it("a typed margin fills the selling price in", () => {
    openPlan();
    type("User margin", "25");
    expect(box("User selling price").value).toBe("2.50");
  });
  it("emptying the selling price removes the margin, and a price below cost is not saved", () => {
    openPlan();
    type("User selling price", "2.50");
    type("User selling price", "");
    expect(box("User margin").value).toBe("");
    type("User selling price", "1.50");
    fireEvent.click(screen.getByRole("button", { name: "Save margin" }));
    expect(mocks.call).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining("cannot be negative"), "bad");
  });
});

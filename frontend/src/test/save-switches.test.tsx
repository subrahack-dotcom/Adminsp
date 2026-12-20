import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Sent = { data: { method: string; path: string; body?: unknown } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider, sendTogether } from "@/components/admin/core";
import { ResetPage } from "@/components/admin/products";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const ROLE = "admin";
const icons = { key: "", save: "", api: "", gear: "", empty: "", price: "", deposit: "", user: "", clock: "", warn: "", users: "", box: "", reset: "", log: "", bank: "", coins: "", check: "", trash: "", plus: "", cross: "", edit: "", test: "", catalog: "", wallet: "" };
const products = [{ id: "p1", name: "Alpha", reset_enabled: false }, { id: "p2", name: "Beta", reset_enabled: true }];
function show() {
  mocks.api.mockImplementation(async ({ data }) => ({ ok: true as const, json: JSON.stringify(data.method === "GET" ? { data: products, total: 2, page: 1, limit: 100 } : {}) }));
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider connected role={ROLE} icons={icons} titles={{}} go={vi.fn()}><ResetPage /></AdminProvider></QueryClientProvider>);
}
const writes = () => mocks.api.mock.calls.map(([sent]) => sent.data).filter((data) => data.method !== "GET");

// Owner's rule: a switch changes on screen at once, and nothing is sent until Save.
describe("switches are saved with one Save button", () => {
  it("changes the switch on screen without sending anything, then sends every change on Save", async () => {
    show();
    const alpha = await screen.findByRole("switch", { name: "Reset for Alpha" });
    fireEvent.click(alpha);
    fireEvent.click(screen.getByRole("switch", { name: "Reset for Beta" }));
    expect(alpha.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: "Reset for Beta" }).getAttribute("aria-checked")).toBe("false");
    expect(writes()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "SAVE CHANGES (2)" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()).toEqual([
      { method: "PATCH", path: "/products/p1", body: { resetEnabled: true } },
      { method: "PATCH", path: "/products/p2", body: { resetEnabled: false } },
    ]);
    await waitFor(() => expect(screen.queryByTestId("save-switches")).toBeNull());
  });
  it("has nothing to save once a switch is put back, and Cancel drops the changes", async () => {
    show();
    const alpha = await screen.findByRole("switch", { name: "Reset for Alpha" });
    fireEvent.click(alpha);
    fireEvent.click(alpha);
    expect(screen.queryByTestId("save-switches")).toBeNull();
    fireEvent.click(alpha);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(alpha.getAttribute("aria-checked")).toBe("false");
    expect(writes()).toEqual([]);
  });
});

describe("sendTogether", () => {
  it("runs independent changes side by side, never more than the limit, and reports a failure only after the rest finished", async () => {
    let running = 0, most = 0, finished = 0;
    const job = (fail = false) => async () => {
      running += 1; most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1; finished += 1;
      if (fail) throw new Error("refused");
    };
    await sendTogether([job(), job(), job(), job(), job()], 2);
    expect(most).toBe(2); expect(finished).toBe(5);
    await expect(sendTogether([job(true), job(), job()], 3)).rejects.toThrow("refused");
    expect(finished).toBe(8);
  });
});

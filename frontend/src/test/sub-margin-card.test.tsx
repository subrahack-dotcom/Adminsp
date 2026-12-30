import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Sent = { data: { method: string; path: string; body?: unknown } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider } from "@/components/admin/core";
import { SubMarginCard } from "@/components/user-sub-margin";
import { isRecord } from "@/lib/json";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const ROLE = "user";
function show(margin: unknown) {
  let saved = margin;
  mocks.api.mockImplementation(async ({ data }) => {
    if (data.method === "PUT" && isRecord(data.body)) saved = data.body["margin"];
    return { ok: true as const, json: JSON.stringify({ margin: saved }) };
  });
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider portal connected role={ROLE} go={vi.fn()}><SubMarginCard /></AdminProvider></QueryClientProvider>);
}
const writes = () => mocks.api.mock.calls.map(([sent]) => sent.data).filter((data) => data.method !== "GET");

describe("Default margin for all sub-sellers", () => {
  it("saves one margin as a percentage or as dollars, and shows what sub-sellers will pay", async () => {
    show(null);
    fireEvent.change(await screen.findByLabelText("Margin (%)"), { target: { value: "10" } });
    expect(screen.getByTestId("sub-margin-example").textContent).toContain("$1.10");
    fireEvent.click(screen.getByRole("button", { name: "Save margin" }));
    await waitFor(() => expect(writes()).toEqual([{ method: "PUT", path: "/sub-sellers/default-margin", body: { margin: { kind: "pct", value: 10 } } }]));
    fireEvent.click(screen.getByRole("button", { name: "Amount ($)" }));
    fireEvent.change(screen.getByLabelText("Margin ($)"), { target: { value: "0.5" } });
    expect(screen.getByTestId("sub-margin-example").textContent).toContain("$1.50");
    fireEvent.click(screen.getByRole("button", { name: "Save margin" }));
    await waitFor(() => expect(writes()[1]?.body).toEqual({ margin: { kind: "fixed", value: 0.5 } }));
  });
  it("refuses a bad margin and removes a saved one", async () => {
    show({ kind: "pct", value: 20 });
    const box = await screen.findByLabelText<HTMLInputElement>("Margin (%)");
    expect(box.value).toBe("20");
    fireEvent.change(box, { target: { value: "-3" } });
    fireEvent.click(screen.getByRole("button", { name: "Save margin" }));
    expect(writes()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Remove margin" }));
    await waitFor(() => expect(writes()).toEqual([{ method: "PUT", path: "/sub-sellers/default-margin", body: { margin: null } }]));
  });
});

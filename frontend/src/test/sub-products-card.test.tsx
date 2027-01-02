import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Sent = { data: { method: string; path: string; body?: unknown } };
const mocks = vi.hoisted(() => ({ api: vi.fn<(sent: Sent) => Promise<{ ok: true; json: string }>>() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/lib/admin-auth.functions", () => ({ adminApi: mocks.api, portalApi: mocks.api }));
import { AdminProvider } from "@/components/admin/core";
import { SubProductsCard, waitingProducts, type SubProduct } from "@/components/user-sub-products";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const ROLE = "user";
const LIST: SubProduct[] = [
  { id: "n1", name: "Brand New", shown: false, is_new: true },
  { id: "n2", name: "Also New", shown: false, is_new: true },
  { id: "o1", name: "Old One", shown: true, is_new: false },
  { id: "o2", name: "Hidden By Me", shown: false, is_new: false },
];
function show(list: SubProduct[]) {
  mocks.api.mockImplementation(async () => ({ ok: true as const, json: JSON.stringify({ data: list }) }));
  render(<QueryClientProvider client={new QueryClient()}><AdminProvider portal connected role={ROLE} go={vi.fn()}><SubProductsCard /></AdminProvider></QueryClientProvider>);
}
const writes = () => mocks.api.mock.calls.map(([sent]) => sent.data).filter((data) => data.method !== "GET");

describe("Products for sub-sellers", () => {
  it("counts only new products that are still hidden as waiting", () => {
    expect(waitingProducts(LIST).map((p) => p.id)).toEqual(["n1", "n2"]);
  });
  it("shows one new product, or all new ones at once, to the sub-sellers", async () => {
    show(LIST);
    expect((await screen.findByTestId("sub-products-waiting")).textContent).toContain("2 new product(s)");
    expect(screen.getByRole("switch", { name: "Show Brand New to sub-sellers" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("switch", { name: "Show Old One to sub-sellers" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("switch", { name: "Show Brand New to sub-sellers" }));
    await waitFor(() => expect(writes()).toEqual([{ method: "PUT", path: "/sub-sellers/products", body: { items: [{ productId: "n1", shown: true }] } }]));
    await waitFor(() => expect(screen.getByRole("button", { name: "Show all new products" })).not.toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "Show all new products" }));
    await waitFor(() => expect(writes()[1]?.body).toEqual({ items: [{ productId: "n1", shown: true }, { productId: "n2", shown: true }] }));
  });
  it("hides a shown product again, and offers no 'show all' when nothing is waiting", async () => {
    show(LIST.filter((p) => !p.is_new));
    fireEvent.click(await screen.findByRole("switch", { name: "Show Old One to sub-sellers" }));
    await waitFor(() => expect(writes()).toEqual([{ method: "PUT", path: "/sub-sellers/products", body: { items: [{ productId: "o1", shown: false }] } }]));
    expect(screen.queryByRole("button", { name: "Show all new products" })).toBeNull();
  });
});

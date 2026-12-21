import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ send: vi.fn(), navigate: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useRouter: () => ({ invalidate: vi.fn() }),
   getRouteApi: () => ({ useLoaderData: () => ({ name: "Test seller", avatar: "T", role: "user", connected: true, wmMain: "none", wmPrice: "none", icons: {}, apiBase: "https://railway.example.test/api/v1" }) }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/admin-auth.functions", () => ({ portalApi: mocks.send, adminApi: mocks.send, lockAdmin: vi.fn(), openSecureAccess: vi.fn(), closeSecureAccess: vi.fn() }));
import { UserDashboard } from "@/components/user-dashboard";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function openPortal(stock = 3, numbered = false, pending = false, glory = false) {
  let purchaseNumber = 0;
  mocks.send.mockImplementation(async ({ data }: { data: { path: string; method: string } }) => {
    const responses: Record<string, unknown> = {
      "/overview": { username: "Test seller", balance_cents: "25925", tier: "user", can_add_funds: true, can_sub_sellers: true, api_enabled: true, parent_id: null, settings: {} },
      "/catalog": { data: [{ id: "p1", name: "Real product", badge: "", plans: [{ id: "day", needs_guild_id: glory, ...(numbered ? { number: 7 } : {}), label: "1 Day", price_cents: 750, stock }, { id: "week", ...(numbered ? { number: 8 } : {}), label: "1 Week", price_cents: 2000, stock: 2 }] }] },
      "/transactions": { data: [], total: 0 },
      "/purchase": { saleId: `sale-${++purchaseNumber}`, status: pending ? "pending" : "completed", key: pending ? "" : "purchased-key", product: "Real product", plan: "1 Day", price_cents: 750, balance_cents: "25175" },
    };
    return { ok: true, json: JSON.stringify(responses[data.path] ?? { data: [], total: 0 }) };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><UserDashboard /></QueryClientProvider>);
}

describe("User generator preserves purchase rules", () => {
  it("stops the batch at the first pending order, without a success key or a second purchase", async () => {
    openPortal(3,false,true);
    await waitFor(()=>expect(screen.getByRole("button",{name:"GENERATE KEYS"})).toBeEnabled());
    fireEvent.click(screen.getByRole("button",{name:"Increase quantity"}));
    fireEvent.click(screen.getByRole("button",{name:"GENERATE KEYS"}));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button",{name:"CONFIRM PURCHASE"}));
    expect(await screen.findByTestId("purchase-success")).toHaveTextContent("PENDING");
    expect(screen.queryByRole("button",{name:"COPY ALL"})).toBeNull();
    expect(mocks.send.mock.calls.filter(([input])=>input.data.method === "POST")).toHaveLength(1);
  });
  it("requires a Guild ID for Glory and forces quantity one", async () => {
    openPortal(3,false,true,true);
    await waitFor(()=>expect(screen.getByRole("button",{name:"GENERATE KEYS"})).toBeEnabled());
    expect(screen.getByRole("button",{name:"Increase quantity"})).toBeDisabled();
    fireEvent.click(screen.getByRole("button",{name:"GENERATE KEYS"}));
    const dialog=screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button",{name:"CONFIRM PURCHASE"}));
    expect(mocks.send.mock.calls.filter(([input])=>input.data.method === "POST")).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("Guild ID"),{target:{value:"123456789"}});
    fireEvent.click(within(dialog).getByRole("button",{name:"CONFIRM PURCHASE"}));
    await screen.findByTestId("purchase-success");
    expect(mocks.send).toHaveBeenCalledWith({data:{method:"POST",path:"/purchase",body:{planId:"day",guild_id:"123456789",idempotency_key:expect.any(String)}}});
  });
  it("charges nothing before confirmation, then sends the selected single plan", async () => {
    openPortal();
    const generate = await screen.findByRole("button", { name: "GENERATE KEYS" });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    const dialog = screen.getByRole("dialog");
    expect(mocks.send.mock.calls.some(([input]) => input.data.method === "POST")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "CONFIRM PURCHASE" }));
    await screen.findByTestId("purchase-success");
    expect(mocks.send).toHaveBeenCalledWith({ data: { method: "POST", path: "/purchase", body: { planId: "day", idempotency_key: expect.any(String) } } });
    expect(mocks.send.mock.calls.filter(([input]) => input.data.method === "POST")).toHaveLength(1);
    expect(screen.getByLabelText("QUANTITY:")).toHaveValue("1");
  });

  it("buys the chosen quantity as separate single-key purchases, never more than the stock", async () => {
    openPortal(3);
    const generate = await screen.findByRole("button", { name: "GENERATE KEYS" });
    await waitFor(() => expect(generate).toBeEnabled());
    const plus = screen.getByRole("button", { name: "Increase quantity" });
    expect(screen.getByRole("button", { name: "Decrease quantity" })).toBeDisabled();
    fireEvent.click(plus); fireEvent.click(plus);
    expect(screen.getByLabelText("QUANTITY:")).toHaveValue("3");
    expect(plus).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Decrease quantity" }));
    expect(screen.getByLabelText("QUANTITY:")).toHaveValue("2");
    expect(screen.getByText("$15.00")).toBeInTheDocument();
    fireEvent.click(generate);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "CONFIRM PURCHASE" }));
    await screen.findByTestId("purchase-success");
    const posts = mocks.send.mock.calls.filter(([input]) => input.data.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts.every(([input]) => input.data.path === "/purchase" && input.data.body.planId === "day")).toBe(true);
  });

  it("tells the buyer to ask the admin for stock instead of charging for an out-of-stock plan", async () => {
    openPortal(0);
    await waitFor(() => expect(screen.getByLabelText("PRODUCT TYPE:")).toHaveTextContent("Real product"));
    expect(screen.queryByText(/out of stock/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "GENERATE KEYS" }));
    expect(await screen.findByText("Out of stock. Tell your admin to add more stock.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.send.mock.calls.some(([input]) => input.data.method === "POST")).toBe(false);
    fireEvent.click(screen.getByLabelText("VALIDITY:"));
    expect(screen.queryByText(/out of stock/i, { selector: "li *" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: /1 Week/ }));
    expect(screen.getByRole("button", { name: "GENERATE KEYS" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "GENERATE KEYS" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "CONFIRM PURCHASE" }));
    await screen.findByTestId("purchase-success");
    expect(mocks.send).toHaveBeenCalledWith({ data: { method: "POST", path: "/purchase", body: { planId: "week", idempotency_key: expect.any(String) } } });
  });
});

async function openApi(numbered = false) {
  openPortal(3, numbered);
  await screen.findByText("Test seller");
  fireEvent.click(screen.getByRole("button", { name: "menu" }));
  fireEvent.click(await screen.findByRole("button", { name: "API Access" }));
  return screen.findByRole("region", { name: "Generate API code" });
}
describe("API generate code", () => {

  it("shows complete Python code for a legacy server without #numbers", async () => {
    const code = await openApi();
    fireEvent.click(screen.getByRole("button", { name: "PYTHON" }));
    await waitFor(() => expect(code).toHaveTextContent('json={"product_id": "day", "quantity": 1, "idempotency_key": "order-1001"}'));
    expect(code).toHaveTextContent("https://railway.example.test/api/v1/generate");
    expect(code).toHaveTextContent('print("Key:", result.get("key", ""))');
    expect(screen.getByRole("button", { name: "PYTHON" })).toHaveAttribute("aria-pressed", "true");
    expect(mocks.send.mock.calls.some(([input]) => input.data.method === "POST")).toBe(false);
  });

  it("uses the searched plan's permanent #ID", async () => {
    const code = await openApi(true);
    fireEvent.click(screen.getByRole("button", { name: "PYTHON" }));
    fireEvent.change(screen.getByLabelText("Search product, duration or ID"), { target: { value: "#8" } });
    await waitFor(() => expect(code).toHaveTextContent('json={"product_id": 8, "quantity": 1, "idempotency_key": "order-1001"}'));
    expect(screen.getByRole("button", { name: "Plan for the example" })).toHaveTextContent("#8 · Real product 1 Week ($20.00)");
  });

  it("keeps code visible without silently choosing a real ID when search has no match", async () => {
    const code = await openApi(true);
    fireEvent.change(screen.getByLabelText("Search product, duration or ID"), { target: { value: "missing product" } });
    await waitFor(() => expect(code).toHaveTextContent('"product_id": "YOUR_PRODUCT_ID"'));
    expect(screen.getByRole("button", { name: "Plan for the example" })).toHaveTextContent("No matching plans");
  });
});
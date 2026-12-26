import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), openModal: vi.fn(), closeModal: vi.fn() }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, openModal: mocks.openModal, closeModal: mocks.closeModal }),
}));
import { LoadBox, loadedText } from "@/components/hosting/bot-load";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const base = "/hosting/bots/b1";
const products = [
  { pid: "p1", name: "Drip Client", plans: 3, loaded: false, category: "Games" },
  { pid: "p2", name: "Windows Key", plans: 1, loaded: true, category: "" },
  { pid: "p3", name: "Drip Lite", plans: 2, loaded: false, category: "Games" },
];
function answers(connection = { api_auto: false, direct_on: false, direct_allowed: false }) {
  mocks.call.mockImplementation(async (method: string, path: string) => {
    if (path.endsWith("/ctl/settings")) return connection;
    if (path.endsWith("/load/preview")) return { products };
    return { products: 2, added: 5, categories_added: 1 };
  });
}
const show = () => render(<QueryClientProvider client={new QueryClient()}><LoadBox base={base} /></QueryClientProvider>);
const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });

describe("Load products pop-up", () => {
  it("lists every product with nothing ticked, and loads only the ticked ones", async () => {
    answers();
    show();
    await waitFor(() => expect(screen.getByText("Drip Client")).toBeTruthy());
    expect(screen.getByText("0 of 3 selected")).toBeTruthy();
    expect(screen.getAllByText((_, el) => /^3 plans · \s*Games/.test(el?.textContent ?? "")).length).toBeGreaterThan(0);
    expect(screen.getByText(/already in your bot/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Load/ }).disabled).toBe(true);
    fireEvent.click(box("Windows Key"));
    fireEvent.click(box("Drip Lite"));
    fireEvent.click(screen.getByRole("button", { name: "Load 2 products" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenLastCalledWith("POST", `${base}/ctl/products/load`, { body: { pids: ["p2", "p3"] } });
    expect(mocks.toast).toHaveBeenCalledWith("2 products loaded · 5 plan prices updated · 1 category added", "ok");
  });
  it("keeps the owner's margins unless the box is ticked: only then is the price update asked for", async () => {
    answers();
    show();
    await waitFor(() => expect(screen.getByText("Drip Client")).toBeTruthy());
    const update = box("Update prices to the shop's default");
    expect(update.checked).toBe(false);
    fireEvent.click(box("Windows Key"));
    fireEvent.click(update);
    fireEvent.click(screen.getByRole("button", { name: "Load 1 product" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenLastCalledWith("POST", `${base}/ctl/products/load`, { body: { pids: ["p2"], reset: true } });
  });
  it("Select all ticks every product, and with a search only the ones shown", async () => {
    answers();
    show();
    await waitFor(() => expect(screen.getByText("Drip Client")).toBeTruthy());
    fireEvent.click(box("Select all"));
    expect(screen.getByText("3 of 3 selected")).toBeTruthy();
    fireEvent.click(box("Select all"));
    expect(screen.getByText("0 of 3 selected")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search products to load"), { target: { value: "drip" } });
    fireEvent.click(box("Select all"));
    expect(screen.getByText("2 of 3 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load 2 products" }));
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalled());
    expect(mocks.call).toHaveBeenLastCalledWith("POST", `${base}/ctl/products/load`, { body: { pids: ["p1", "p3"] } });
  });
  it("marks products that came after the last Load as NEW and names a moved price without amounts", async () => {
    mocks.call.mockImplementation(async (method: string, path: string) => {
      if (path.endsWith("/ctl/settings")) return { api_auto: false, direct_on: false, direct_allowed: false };
      return { products: [
        { pid: "p1", name: "Drip Client", plans: 3, loaded: false, category: "" },
        { pid: "p2", name: "Windows Key", plans: 1, loaded: true, category: "", change: "up" },
        { pid: "p3", name: "Drip Lite", plans: 2, loaded: true, category: "", change: "down" },
        { pid: "p4", name: "Old Key", plans: 1, loaded: true, category: "", change: "" },
      ] };
    });
    show();
    await waitFor(() => expect(screen.getByText("Drip Client")).toBeTruthy());
    expect(screen.getAllByTestId("new-product").map((t) => t.parentElement?.textContent?.replace(/\d+ plan.*/, ""))).toEqual(["Drip Client NEW"]);
    expect(screen.getAllByTestId("price-move").map((t) => t.parentElement?.textContent?.replace(/\d+ plan.*/, ""))).toEqual(["Windows Key  Price up", "Drip Lite  Price down"]);
  });
  it("shows no NEW tag on a first Load, when nothing is in the bot yet", async () => {
    mocks.call.mockImplementation(async (method: string, path: string) => (path.endsWith("/ctl/settings") ? { api_auto: false, direct_on: false, direct_allowed: false }
      : { products: products.map((p) => ({ ...p, loaded: false })) }));
    show();
    await waitFor(() => expect(screen.getByText("Drip Client")).toBeTruthy());
    expect(screen.queryByTestId("new-product")).toBeNull();
  });
  it("with no API key set it says so and reads nothing", async () => {
    answers({ api_auto: true, direct_on: false, direct_allowed: false });
    show();
    await waitFor(() => expect(screen.getByText(/API key is not set/)).toBeTruthy());
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });
  it("words the result for one product and for prices the owner already has", () => {
    expect(loadedText({ products: 1, added: 0 })).toBe("1 product loaded · your prices kept");
    expect(loadedText({ products: 4, added: 1, categories_added: 2 })).toBe("4 products loaded · 1 plan price updated · 2 categories added");
  });
});

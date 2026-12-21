import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), data: {} as unknown }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast }),
  useAdminQuery: () => ({ data: mocks.data, error: null, refetch: vi.fn() }),
}));
import { PaymentTab } from "@/components/hosting/bot-panel";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const settings = (extra: Record<string, string>) => ({ settings: { payment_provider: "fampay", fampay_api_key: "", paytm_gateway_api_key: "", ...extra }, famgateway: false, api_auto: true, direct_allowed: false, direct_on: false });
const show = (extra: Record<string, string>) => { mocks.data = settings(extra); render(<QueryClientProvider client={new QueryClient()}><PaymentTab base="/hosting/bots/b1" /></QueryClientProvider>); };

describe("Manage My Shop → Payment → Pay by link button", () => {
  it("is off until the bot owner turns it on, and is saved with the payment card", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ pay_link: "0" });
    const toggle = screen.getByRole("switch", { name: "Pay by link button" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(mocks.call).not.toHaveBeenCalled();   // a switch never sends on tap
    fireEvent.click(screen.getByRole("button", { name: /Save payment/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/settings", { body: { values: { payment_provider: "fampay", fampay_api_key: "", paytm_gateway_api_key: "", pay_link: "1" } } });
  });
  it("is not shown, and not saved, on a server that does not know the switch yet", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({});
    expect(screen.queryByRole("switch", { name: "Pay by link button" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Save payment/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/settings", { body: { values: { payment_provider: "fampay", fampay_api_key: "", paytm_gateway_api_key: "" } } });
  });
});

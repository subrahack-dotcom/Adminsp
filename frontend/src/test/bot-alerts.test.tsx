import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), data: {} as unknown }));
vi.mock("@/components/admin/core", () => ({ useAdmin: () => ({ call: mocks.call, toast: mocks.toast }), useAdminQuery: () => ({ data: mocks.data, error: null }) }));
import { AlertsTab } from "@/components/hosting/bot-alerts";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const open = {
  allowed: true, on: false, token_hint: "", bot_username: "", send_admin: true, extra_ids: [], events: { deposit: true, purchase: true }, max_ids: 5, admin_tg_id: "8200000001",
  kinds: [{ id: "deposit", label: "New deposit (waiting for payment)" }, { id: "purchase", label: "Purchase delivered (with the key)" }],
};
const show = (data: unknown) => { mocks.data = data; render(<QueryClientProvider client={new QueryClient()}><AlertsTab base="/hosting/bots/b1" /></QueryClientProvider>); };

describe("Manage My Shop → Alerts", () => {
  it("shows nothing to set while the admin has not opened alerts for the bot", () => {
    show({ allowed: false });
    expect(screen.getByText("This is not open for your bot yet. Ask the admin to turn it on.")).toBeTruthy();
    expect(screen.queryByLabelText("Alert bot token")).toBeNull();
  });
  it("refuses to switch on without the second bot's token, then saves the token, the receivers and the chosen alerts", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show(open);
    fireEvent.click(screen.getByRole("switch", { name: "Send admin alerts" }));
    fireEvent.click(screen.getByRole("button", { name: /Save admin alerts/ }));
    expect(mocks.toast).toHaveBeenCalledWith("Paste the alert bot token first", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Alert bot token"), { target: { value: " 987654321:BBHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw " } });
    fireEvent.change(screen.getByLabelText("Telegram ID"), { target: { value: "5400113187" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("switch", { name: "New deposit (waiting for payment)" }));
    fireEvent.click(screen.getByRole("button", { name: /Save admin alerts/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/alerts", { body: { on: true, token: "987654321:BBHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw", send_admin: true, extra_ids: ["5400113187"], events: { deposit: false, purchase: true } } });
  });
});

describe("Manage My Shop → Alerts: a test that arrives while real alerts are off", () => {
  it("says that real events are not reported, and lists how the last real alerts ended", async () => {
    const warning = 'The test arrived, but "Send admin alerts" is switched off, so real deposits, payments and purchases are not reported. Turn it on and press Save.';
    mocks.call.mockResolvedValue({ ok: true, sent: 1, failed: [], warning });
    show({ ...open, token_hint: "••••Dsaw", bot_username: "my_alert_bot", recent: [{ kind: "purchase", state: "failed", created_at: "2026-12-16T01:00:00.000Z" }] });
    expect(screen.getByText("Not delivered (see Logs)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send a test alert" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(warning, "bad"));
    expect(screen.getByRole("alert").textContent).toBe(warning);
  });
  it("says after a test which alert emojis went as premium and which have none saved", async () => {
    mocks.call.mockResolvedValue({ ok: true, sent: 1, failed: [], premium: { used: ["🚨"], missing: ["👤", "💰"] } });
    show({ ...open, token_hint: "••••Dsaw", bot_username: "my_alert_bot" });
    fireEvent.click(screen.getByRole("button", { name: "Send a test alert" }));
    await waitFor(() => expect(screen.getByText("Sent as premium (1): 🚨")).toBeTruthy());
    expect(screen.getByText(/these stay normal \(2\): 👤 💰/)).toBeTruthy();
  });
});

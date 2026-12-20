import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ownerProblem } from "@/lib/bot-owners";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), data: {} as unknown }));
vi.mock("@/components/admin/core", () => ({ useAdmin: () => ({ call: mocks.call, toast: mocks.toast }), useAdminQuery: () => ({ data: mocks.data, error: null }) }));
import { OwnersCard } from "@/components/hosting/bot-owners";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const saved = { admin_tg_id: "8200000001", ids: ["5400113187"], max: 5 };

describe("extra bot owners", () => {
  it("takes only a new numeric Telegram ID, never the bot admin or an owner twice, and at most the limit", () => {
    expect(ownerProblem(" 6100224455 ", saved)).toBeNull();
    expect(ownerProblem("@someone", saved)).toBe("Enter a numeric Telegram ID, like 5400113187");
    expect(ownerProblem("8200000001", saved)).toBe("This ID is already the bot admin");
    expect(ownerProblem("5400113187", saved)).toBe("This ID is already an owner");
    expect(ownerProblem("6100224455", { ...saved, ids: ["71000001", "71000002", "71000003", "71000004", "71000005"] })).toBe("At most 5 extra owners");
  });
  it("adds an owner to the saved list and removes one from it", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    mocks.data = saved;
    render(<QueryClientProvider client={new QueryClient()}><OwnersCard base="/hosting/bots/b1" /></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("Owner Telegram ID"), { target: { value: "8200000001" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(mocks.toast).toHaveBeenCalledWith("This ID is already the bot admin", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Owner Telegram ID"), { target: { value: "6100224455" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/owners", { body: { ids: ["5400113187", "6100224455"] } }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Remove 5400113187" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Remove 5400113187" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/owners", { body: { ids: [] } }));
  });
});

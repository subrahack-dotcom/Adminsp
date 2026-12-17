import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn() }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, openModal: vi.fn(), closeModal: vi.fn() }),
  useAdminQuery: () => ({ data: undefined, error: null }),
  money: (cents: string | number) => `$${(Number(cents) / 100).toFixed(2)}`,
  when: (text: string) => text,
}));
import { BotCreditCard } from "@/components/user-hosting";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const show = () => render(<QueryClientProvider client={new QueryClient()}><BotCreditCard credit="250" /></QueryClientProvider>);

describe("Seller: bot credit", () => {
  it("shows the bot credit and redeems the admin's code", async () => {
    mocks.call.mockResolvedValue({ added_cents: "750", bot_credit_cents: "1000" });
    show();
    expect(screen.getByText("🤖 Bot credit: $2.50")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Redeem code"), { target: { value: " BOT-ABCD-EFGH-JKMN " } });
    fireEvent.click(screen.getByRole("button", { name: /REDEEM/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("$7.50 bot credit added", "ok"));
    expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/redeem", { body: { code: "BOT-ABCD-EFGH-JKMN" } });
  });
  it("asks for a code before sending anything", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: /REDEEM/ }));
    expect(mocks.toast).toHaveBeenCalledWith("Enter the redeem code", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
  });
});

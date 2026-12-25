import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn() }));
vi.mock("@/components/admin/core", () => ({ money: (c: string | number) => `$${(Number(c) / 100).toFixed(2)}`, useAdmin: () => ({ call: mocks.call, toast: mocks.toast }) }));
import { PaymentScreen, timeLeft, type PayOrder } from "@/components/user-payment";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const order: PayOrder = { id: "o1", status: "pending", pay_cents: "300", credit_cents: "1200", inr: "300", upi_id: "shop@upi", upi_intent: "", qr_url: "data:image/png;base64,AA==", expires_at: "2030-01-01T00:00:00Z" };
function open() {
  mocks.call.mockImplementation(async (method: string) => (method === "GET" ? order : {}));
  const onClose = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><PaymentScreen order={order} onClose={onClose} /></QueryClientProvider>);
  return onClose;
}
const cancels = () => mocks.call.mock.calls.filter(([method]) => method === "POST");

describe("Cancelling a UPI order asks first", () => {
  it("keeps the order when the user chooses to keep waiting", () => {
    const onClose = open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this order" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("If you have already paid, do not cancel.");
    expect(cancels()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Keep waiting" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(cancels()).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("asks before closing a waiting order from the top close button", () => {
    const onClose = open();
    fireEvent.click(screen.getByRole("button", { name: "Close payment" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Cancel this payment?");
    expect(onClose).not.toHaveBeenCalled();
    expect(cancels()).toHaveLength(0);
  });

  it("cancels only after YES, CANCEL", async () => {
    const onClose = open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this order" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, cancel" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(cancels()).toEqual([["POST", "/payments/o1/cancel"]]);
  });
});

describe("A waiting payment keeps the user informed", () => {
  it("shows the time left to pay and nothing once it is over", () => {
    expect(timeLeft("2030-01-01T00:09:05Z", Date.parse("2030-01-01T00:00:00Z"))).toBe("9:05");
    expect(timeLeft("2030-01-01T00:00:00Z", Date.parse("2030-01-01T00:00:01Z"))).toBe("");
  });

  it("says so when the payment could not be checked, and checks again on request", async () => {
    mocks.call.mockRejectedValue(new Error("The payment service could not be reached. Try again."));
    render(<QueryClientProvider client={new QueryClient()}><PaymentScreen order={order} onClose={vi.fn()} /></QueryClientProvider>);
    expect(await screen.findByRole("alert")).toHaveTextContent("We could not check your payment just now. If you have paid, do not pay again");
    mocks.call.mockResolvedValue({ ...order, status: "paid", balance_cents: "1200" });
    fireEvent.click(screen.getByRole("button", { name: "I have paid - check now" }));
    expect(await screen.findByText("Payment received")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

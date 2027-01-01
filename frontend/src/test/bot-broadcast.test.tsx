import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), status: {} as unknown }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast }),
  useAdminQuery: (path: string) => ({ data: path.endsWith("/broadcast") ? mocks.status : { users: 12 }, error: null, refetch: vi.fn() }),
}));
import { BroadcastTab } from "@/components/hosting/bot-panel";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const idle = { state: "idle", total: 0, sent: 0, failed: 0, blocked: 0, max_buttons: 2 };
const show = (status: unknown) => { mocks.status = status; render(<QueryClientProvider client={new QueryClient()}><BroadcastTab base="/hosting/bots/b1" /></QueryClientProvider>); };

describe("Manage My Shop → Broadcast", () => {
  it("sends a test to the bot admin only, without starting the broadcast", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    const confirm = vi.spyOn(window, "confirm");
    show({ ...idle, can_test: true });
    fireEvent.click(screen.getByRole("button", { name: /Send a test to me only/ }));
    expect(mocks.toast).toHaveBeenCalledWith("Write a message first", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Broadcast message"), { target: { value: " Sale today " } });
    fireEvent.click(screen.getByRole("button", { name: /Send a test to me only/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/broadcast/test", { body: { text: "Sale today" } });
    expect(confirm).not.toHaveBeenCalled();
    // The typed message stays, ready to be sent to everyone after the test.
    expect(screen.getByLabelText<HTMLTextAreaElement>("Broadcast message").value).toBe(" Sale today ");
  });
  it("hides the test button on a server that cannot send one yet", () => {
    show(idle);
    expect(screen.queryByRole("button", { name: /Send a test to me only/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Send to all users/ })).toBeTruthy();
  });
  it("lets the owner pick a colour for a button and sends it with the broadcast", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ ...idle, can_test: true, button_colors: ["red", "green", "blue", "yellow"] });
    fireEvent.change(screen.getByLabelText("Broadcast message"), { target: { value: "Sale today" } });
    fireEvent.click(screen.getByRole("button", { name: /Add a button/ }));
    fireEvent.change(screen.getByLabelText("Button 1 name"), { target: { value: "Buy now" } });
    fireEvent.click(screen.getByRole("button", { name: "Green" }));
    expect(screen.getByRole("button", { name: "Green" }).getAttribute("aria-pressed")).toBe("true");
    // Only the chosen colour is marked as picked, and it is named under the choices.
    expect(screen.getByRole("button", { name: "Default" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("Selected color:").textContent).toBe("Selected color: Green");
    expect(screen.getByTestId("broadcast-buttons-preview").querySelector("[data-color='green']")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Send a test to me only/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/broadcast/test", { body: { text: "Sale today", buttons: [{ label: "Buy now", kind: "bot", value: "", color: "green" }] } });
    // Back to Default: no colour is sent.
    fireEvent.click(screen.getByRole("button", { name: "Default" }));
    fireEvent.click(screen.getByRole("button", { name: /Send a test to me only/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(2));
    expect(mocks.call).toHaveBeenLastCalledWith("POST", "/hosting/bots/b1/broadcast/test", { body: { text: "Sale today", buttons: [{ label: "Buy now", kind: "bot", value: "" }] } });
  });
  it("offers no colours on a server that cannot send them yet", () => {
    show(idle);
    fireEvent.click(screen.getByRole("button", { name: /Add a button/ }));
    expect(screen.queryByRole("button", { name: "Green" })).toBeNull();
  });
  it("shows the style buttons and the styled preview on a server that sends styles, and neither on an older one", () => {
    show({ ...idle, text_styles: true });
    const bar = screen.getByRole("toolbar", { name: "Text style" });
    expect([...bar.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["B", "I", "U", "S", "Mono", "Block", "Quote", "Expand quote", "Spoiler", "Link"]);
    fireEvent.change(screen.getByLabelText("Broadcast message"), { target: { value: "Sale <b>today</b>" } });
    const preview = screen.getByTestId("broadcast-preview");
    expect(preview.textContent).toBe("Sale today");          // the tags are shown as the style, not as text
    const word = (t: string) => [...preview.querySelectorAll<HTMLElement>("span")].find((el) => el.textContent === t);
    expect([word("today")?.style.fontWeight, word("Sale ")?.style.fontWeight]).toEqual(["800", "400"]);
    cleanup();
    show(idle);
    expect(screen.queryByRole("toolbar", { name: "Text style" })).toBeNull();
  });
});

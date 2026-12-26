import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), role: "admin" }));
vi.mock("@/components/admin/core", () => ({
  Ei: () => null,
  SaveSwitches: () => null,
  useSwitches: () => ({ count: 0, busy: false, bind: () => ({ on: false, onChange: () => undefined }) }),
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, role: mocks.role }),
  useAdminQuery: () => ({ data: { max: 500, shared: true, admin: true, bot_username: "", admin_tg_id: "", emojis: [{ n: 100001, id: "111", fallback: "🔥", image: "", mine: true }] }, error: null }),
}));
import { PremiumEmojis } from "@/components/admin/premium-emojis";

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.role = "admin"; });
const show = () => render(<QueryClientProvider client={new QueryClient()}><PremiumEmojis /></QueryClientProvider>);

it("sends the pack link to the server and says how many emojis were added, skipped and left out", async () => {
  mocks.call.mockResolvedValue({ title: "Rockets", found: 120, added: 90, already: 10, full: 20, total: 500, max: 500 });
  show();
  fireEvent.change(screen.getByLabelText("Emoji pack link"), { target: { value: " https://t.me/addemoji/Rockets " } });
  fireEvent.click(screen.getByRole("button", { name: "Load pack" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Rockets: 90 of 120 emojis added, 10 already saved\. Total 500 \/ 500\..*20 did not fit/));
  expect(mocks.call).toHaveBeenCalledWith("POST", "/hosted-bots/default-design/ctl/emojis/pack", { body: { link: "https://t.me/addemoji/Rockets" } });
});
it("lists the saved emojis with a remove button for the main admin", () => {
  show();
  fireEvent.click(screen.getByRole("button", { name: "Show saved emojis" }));
  expect(screen.getByTestId("emoji-library").textContent).toMatch(/1 \/ 500/);
  expect(screen.getByRole("button", { name: "Remove premium emoji 100001" })).toBeTruthy();
});
it("offers a manager no pack loader, as the server refuses it", () => {
  mocks.role = "manager";
  show();
  expect(screen.queryByLabelText("Emoji pack link")).toBeNull();
});

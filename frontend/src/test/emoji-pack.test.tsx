import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), role: "admin", pictures: null as { missing: number; total: number } | null }));
vi.mock("@/components/admin/core", () => ({
  Ei: () => null,
  SaveSwitches: () => null,
  useSwitches: () => ({ count: 0, busy: false, bind: () => ({ on: false, onChange: () => undefined }) }),
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast, role: mocks.role }),
  useAdminQuery: (path: string) => path.endsWith("/pictures") ? { data: mocks.pictures, error: null } : ({ data: { max: 500, shared: true, admin: true, bot_username: "", admin_tg_id: "", emojis: [{ n: 100001, id: "111", fallback: "🔥", image: "", mine: true }] }, error: null }),
}));
import { PremiumEmojis } from "@/components/admin/premium-emojis";

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.role = "admin"; mocks.pictures = null; });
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

it("says how many saved emojis have no picture and fetches them step by step until the server says the list is done", async () => {
  mocks.pictures = { missing: 70, total: 300 };
  mocks.call
    .mockResolvedValueOnce({ fixed: 55, none: 3, failed: 2, next: 100060, missing: 15, total: 300 })
    .mockResolvedValueOnce({ fixed: 9, none: 1, failed: 0, next: null, missing: 6, total: 300 });
  show();
  expect(screen.getByTestId("emoji-pictures").textContent).toMatch(/70 of 300 saved emojis have no picture/);
  fireEvent.click(screen.getByRole("button", { name: "Fetch missing pictures" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/64 pictures fetched\..*2 could not be fetched.*4 have no still picture/));
  expect(mocks.call.mock.calls).toEqual([
    ["POST", "/hosted-bots/default-design/ctl/emojis/pictures", { body: { after: 0 } }],
    ["POST", "/hosted-bots/default-design/ctl/emojis/pictures", { body: { after: 100060 } }],
  ]);
});
it("shows no picture section on a server that does not count pictures yet, or to a manager", () => {
  show();
  expect(screen.queryByTestId("emoji-pictures")).toBeNull();
  cleanup();
  mocks.role = "manager"; mocks.pictures = { missing: 5, total: 10 };
  show();
  expect(screen.queryByTestId("emoji-pictures")).toBeNull();
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), role: "admin", pictures: null as { missing: number; total: number; max?: number; max_low?: number; max_high?: number | null } | null }));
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

// The main admin sets the list's limit inside the range the server names (an older server: 10 to 2000), and the counts are read again after it.
it("saves a new emoji limit only inside the range, and reads the counts again", async () => {
  mocks.pictures = { missing: 0, total: 300, max: 500, max_low: 10, max_high: 2000 };
  mocks.call.mockImplementation(async () => { mocks.pictures = { missing: 0, total: 300, max: 600, max_low: 10, max_high: 2000 }; return { ok: true }; });
  const client = new QueryClient();
  const refresh = vi.spyOn(client, "invalidateQueries");
  render(<QueryClientProvider client={client}><PremiumEmojis /></QueryClientProvider>);
  const card = screen.getByTestId("emoji-limit");
  expect(card.textContent).toMatch(/300 of 500 saved\. Choose a limit from 10 to 2000\..*deletes no emoji/);
  const input = screen.getByRole("spinbutton", { name: "Emoji limit" });
  const save = screen.getByRole("button", { name: "Save limit" });
  for (const wrong of ["9", "2001", "600.5", ""]) {
    fireEvent.change(input, { target: { value: wrong } });
    fireEvent.click(save);
  }
  expect(mocks.call).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledWith("Enter a whole number from 10 to 2000", "bad");
  fireEvent.change(input, { target: { value: "600" } });
  fireEvent.click(save);
  await waitFor(() => expect(card.textContent).toMatch(/300 of 600 saved/));
  expect(mocks.call.mock.calls).toEqual([["POST", "/hosted-bots/default-design/ctl/emojis/limit", { body: { max: 600 } }]]);
  expect(refresh).toHaveBeenCalledWith({ queryKey: ["admin"] });
});

// Owner's rule (2026-12-30): the limit is any whole number from 0 up, with no upper end.
it("lets the admin set any emoji limit from 0 up when the server names no upper end", async () => {
  mocks.pictures = { missing: 0, total: 300, max: 500, max_low: 0, max_high: null };
  mocks.call.mockResolvedValue({ ok: true });
  show();
  const card = screen.getByTestId("emoji-limit");
  expect(card.textContent).toMatch(/Choose any limit from 0 up; there is no upper limit\./);
  const input = screen.getByRole("spinbutton", { name: "Emoji limit" });
  const save = screen.getByRole("button", { name: "Save limit" });
  for (const wrong of ["-1", "600.5", ""]) {
    fireEvent.change(input, { target: { value: wrong } });
    fireEvent.click(save);
  }
  expect(mocks.call).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledWith("Enter a whole number, 0 or more", "bad");
  for (const right of ["0", "1000000"]) {
    fireEvent.change(input, { target: { value: right } });
    fireEvent.click(save);
    await waitFor(() => expect(mocks.call).toHaveBeenLastCalledWith("POST", "/hosted-bots/default-design/ctl/emojis/limit", { body: { max: Number(right) } }));
  }
});

it("lists why each emoji has no picture, the ones to try again first", async () => {
  mocks.pictures = { missing: 2, total: 40 };
  mocks.call.mockResolvedValue({
    fixed: 0, none: 1, failed: 1, next: null, missing: 2, total: 40,
    problems: [
      { n: 100007, fallback: "🛒", again: false, why: "Telegram said: Bad Request: custom emoji not allowed" },
      { n: 100009, fallback: "🔥", again: true, why: "Telegram asked to wait (too many requests)" },
    ],
  });
  show();
  fireEvent.click(screen.getByRole("button", { name: "Fetch missing pictures" }));
  const rows = await screen.findAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual([
    "🔥 #100009 · Try againTelegram asked to wait (too many requests)",
    "🛒 #100007Telegram said: Bad Request: custom emoji not allowed",
  ]);
  expect(screen.getByRole("status").textContent).not.toMatch(/Telegram was busy/);
});

it("goes through a list of 2000 emojis to its end", async () => {
  mocks.pictures = { missing: 2000, total: 2000 };
  let step = 0;
  mocks.call.mockImplementation(async () => { step += 1; return { fixed: 1, none: 0, failed: 0, next: step < 34 ? step : null, missing: 2000 - step, total: 2000 }; });
  show();
  fireEvent.click(screen.getByRole("button", { name: "Fetch missing pictures" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/34 pictures fetched/));
  expect(mocks.call).toHaveBeenCalledTimes(34);
});

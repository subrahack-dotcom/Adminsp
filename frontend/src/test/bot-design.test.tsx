import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { draftOf, isStandard, moveItem, previewParts, rowsOf, screenProblem, standardDraft, withEmoji, type DesignButton, type DesignData, type DesignScreen } from "@/lib/bot-design";

const mocks = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), data: {} as unknown, emojis: null as unknown }));
vi.mock("@/components/admin/core", () => ({
  useAdmin: () => ({ call: mocks.call, toast: mocks.toast }),
  useAdminQuery: (path: string) => ({ data: path.endsWith("/ctl/emojis") ? mocks.emojis : mocks.data, error: null, refetch: vi.fn() }),
}));
import { DesignTab } from "@/components/hosting/bot-design";

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.emojis = null; });
const b = (id: string, label: string, color: DesignButton["color"] = "green"): DesignButton => ({ id, label, color });
const menuRows = [[b("shop", "Shop Now")], [b("profile", "My Profile"), b("addbal", "Add Balance")], [b("support", "Support", "blue")]];
const menu: DesignScreen = { id: "menu", title: "Start menu", note: "First screen.", max_text: 1500, text: "<b>{SHOP}</b>\nHello, {name}!", rows: menuRows, custom: false, default_text: "<b>{SHOP}</b>\nHello, {name}!", default_rows: menuRows,
  fields: [{ key: "SHOP", help: "your shop name in capital letters", sample: "RAJ KEYS" }, { key: "name", help: "the customer's name", sample: "Rahul" }], locked: [], opens: { profile: "profile" }, sample_rows: [] };
const profileRows = [[b("keys", "My Keys")], [b("back", "Back", "red")]];
const profile: DesignScreen = { id: "profile", title: "My Profile", note: "Account page.", max_text: 1500, text: "Balance: {balance}", rows: profileRows, custom: false, default_text: "Balance: {balance}", default_rows: profileRows,
  fields: [{ key: "balance", help: "wallet balance", sample: "₹250.00" }], locked: ["back"], opens: { back: "menu" }, sample_rows: [] };
const data: DesignData = { max_label: 40, max_per_row: 2, colors: ["none", "red", "green", "blue", "yellow"], screens: [menu, profile] };
const show = (d: DesignData = data) => { mocks.data = d; render(<QueryClientProvider client={new QueryClient()}><DesignTab base="/hosting/bots/b1" /></QueryClientProvider>); };
const previewNames = () => [...screen.getByTestId("design-preview").querySelectorAll("[data-button]")].map((el) => el.textContent);

describe("bot design rules", () => {
  it("two half-line buttons that follow each other share a line; everything else gets its own line", () => {
    const item = (id: string, half: boolean) => ({ ...b(id, id), half });
    const ids = (items: ReturnType<typeof item>[]) => rowsOf(items).map((row) => row.map((x) => x.id));
    expect(ids([item("a", false), item("b", true), item("c", true), item("d", true), item("e", false), item("f", true)])).toEqual([["a"], ["b", "c"], ["d"], ["e"], ["f"]]);
    expect(ids([item("a", true), item("b", true), item("c", true), item("d", true)])).toEqual([["a", "b"], ["c", "d"]]);
    // The saved lines come back as the same list, and buttons missing from the screen are the hidden ones.
    const draft = draftOf("Hi", [[b("profile", "Me"), b("shop", "Buy")]], menuRows);
    expect(draft.items.map((x) => [x.id, x.half])).toEqual([["profile", true], ["shop", true]]);
    expect(draft.hidden.map((x) => x.id)).toEqual(["addbal", "support"]);
    expect(rowsOf(standardDraft(menu).items)).toEqual(menuRows);
    expect(isStandard(menu, standardDraft(menu))).toBe(true);
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
  });
  it("says what stops a screen from being saved", () => {
    const d = standardDraft(menu);
    expect(screenProblem(menu, d)).toBeNull();
    expect(screenProblem(menu, { ...d, text: "  " })).toBe("Write the message for the Start menu screen");
    expect(screenProblem(menu, { ...d, text: "x".repeat(1501) })).toBe("The Start menu message can have at most 1500 characters");
    expect(screenProblem(menu, { ...d, items: [] })).toBe("Keep at least one button on the Start menu screen");
    expect(screenProblem(menu, { ...d, items: [{ ...b("shop", "  "), half: false }] })).toBe("Give every button a name");
  });
  it("previews the message with made-up values, bold only where it is closed properly", () => {
    expect(previewParts("<b>{SHOP}</b> hi {name} {other} <x> </b>", menu.fields)).toEqual([{ text: "RAJ KEYS", bold: true }, { text: " hi Rahul {other} <x> </b>" }]);
    expect(withEmoji("Shop Now", "🛒")).toBe("🛒 Shop Now");
    expect(withEmoji("🛒 Shop Now", "🔥")).toBe("🔥 Shop Now");
  });
});

describe("Manage My Shop → Design", () => {
  it("starts from the standard design and saves a renamed, recoloured, moved and hidden button", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show();
    expect(previewNames()).toEqual(["Shop Now", "My Profile ›", "Add Balance", "Support"]);
    expect(screen.getByTestId("design-preview-text").textContent).toBe("RAJ KEYS\nHello, Rahul!");
    expect(screen.queryByTestId("design-unsaved")).toBeNull();

    fireEvent.change(screen.getByLabelText("Screen message"), { target: { value: " Welcome {name} " } });
    fireEvent.click(screen.getByRole("button", { name: "Edit Shop Now" }));
    fireEvent.change(screen.getByLabelText("Name of shop"), { target: { value: "Buy keys" } });
    fireEvent.click(screen.getByRole("button", { name: "Use 🛒" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Button color" })).getByRole("button", { name: "Red" }));
    fireEvent.click(screen.getByRole("button", { name: "Move 🛒 Buy keys down" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit Add Balance" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide this button" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit Support" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Width" })).getByRole("button", { name: "Half line" }));
    // The preview follows every change: My Profile and Buy keys now share no line, and Support stays alone under them.
    expect(previewNames()).toEqual(["My Profile ›", "🛒 Buy keys", "Support"]);
    expect(screen.getByTestId("design-preview").querySelector("[data-button='shop']")?.getAttribute("data-color")).toBe("red");
    expect(screen.getByTestId("design-unsaved").textContent).toMatch(/Not saved yet/);

    fireEvent.click(screen.getByRole("button", { name: /Save design/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/design", { body: { screens: {
      menu: { text: "Welcome {name}", rows: [[b("profile", "My Profile")], [b("shop", "🛒 Buy keys", "red")], [b("support", "Support", "blue")]] },
      profile: { text: "Balance: {balance}", rows: profileRows },
    } } });
    // A hidden button can be shown again.
    fireEvent.click(screen.getByRole("button", { name: "Show Add Balance" }));
    expect(previewNames()).toContain("Add Balance");
  });
  it("refuses a button without a name before anything is sent", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Edit Shop Now" }));
    fireEvent.change(screen.getByLabelText("Name of shop"), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: /Save design/ }));
    expect(mocks.toast).toHaveBeenCalledWith("Give every button a name", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it("opens the next screen from the preview, where Back can be restyled but never hidden", () => {
    show();
    fireEvent.click(screen.getByTestId("design-preview").querySelector("[data-button='profile']") as HTMLElement);
    expect(screen.getByRole("tab", { name: "My Profile" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("design-preview-text").textContent).toBe("Balance: ₹250.00");
    fireEvent.click(screen.getByRole("button", { name: "Edit Back" }));
    expect(screen.queryByRole("button", { name: "Hide this button" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit My Keys" }));
    expect(screen.getByRole("button", { name: "Hide this button" })).toBeTruthy();
  });
  it("shows a button's {word} as its sample value, like the price on Unlock Reseller", () => {
    const reseller: DesignScreen = { id: "reseller", title: "Unlock Reseller", note: "Reseller page.", max_text: 1500, text: "Price {price}", rows: [[b("unlock", "Unlock Reseller ({price})")], [b("back", "Back", "red")]], custom: false,
      default_text: "Price {price}", default_rows: [[b("unlock", "Unlock Reseller ({price})")], [b("back", "Back", "red")]], fields: [{ key: "price", help: "your reseller upgrade price", sample: "₹250.00" }], locked: ["back"], opens: { back: "menu" }, sample_rows: [] };
    show({ ...data, screens: [{ ...menu, rows: [...menuRows, [b("reseller", "Unlock Reseller")]], default_rows: [...menuRows, [b("reseller", "Unlock Reseller")]], opens: { profile: "profile", reseller: "reseller" } }, profile, reseller] });
    fireEvent.click(screen.getByTestId("design-preview").querySelector("[data-button='reseller']") as HTMLElement);
    expect(screen.getByRole("tab", { name: "Unlock Reseller" }).getAttribute("aria-selected")).toBe("true");
    expect(previewNames()).toEqual(["Unlock Reseller (₹250.00)", "Back ›"]);
  });
  it("has one Half line / Full line choice for every product, saved as soon as it is tapped", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ ...data, products_full_line: false });
    const group = within(screen.getByRole("group", { name: "Product button width" }));
    expect(group.getByRole("button", { name: "✓ Half line" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(group.getByRole("button", { name: "Full line" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/design/products-line", { body: { full: true } }));
  });
  it("puts every screen back to the standard design after asking", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    show({ ...data, screens: [{ ...menu, custom: true, text: "My text", rows: [[b("shop", "Go", "red")]] }, profile] });
    expect(previewNames()).toEqual(["Go"]);
    fireEvent.click(screen.getByRole("button", { name: "Reset every screen to the standard design" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/design", { body: { screens: { menu: { text: menu.default_text, rows: menuRows }, profile: { text: profile.default_text, rows: profileRows } } } });
    expect(previewNames()).toEqual(["Shop Now", "My Profile ›", "Add Balance", "Support"]);
  });
  it("puts the owner's saved premium emojis into a message and before a button's name", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    mocks.emojis = { max: 150, bot_username: "raj_keys_bot", admin_tg_id: "8200000001", emojis: [{ n: 3, id: "111", fallback: "🔥", image: "data:image/webp;base64,AAAA" }, { n: 5, id: "222", fallback: "⭐", image: "" }] };
    show();
    expect(screen.getByTestId("emoji-library").textContent).toMatch(/2 \/ 150/);
    expect(screen.getByTestId("emoji-library").textContent).toMatch(/@raj_keys_bot/);
    fireEvent.change(screen.getByLabelText("Screen message"), { target: { value: "Hi " } });
    fireEvent.click(within(screen.getByRole("group", { name: "Add a premium emoji to the message" })).getByRole("button", { name: "Premium emoji 3" }));
    expect((screen.getByLabelText("Screen message") as HTMLTextAreaElement).value).toBe("Hi {e3}");
    // The preview shows the emoji itself, not its code.
    expect(screen.getByTestId("design-preview-text").querySelector("[data-emoji='3'] img")?.getAttribute("src")).toBe("data:image/webp;base64,AAAA");
    expect(screen.getByTestId("design-preview-text").textContent).toBe("Hi ");
    fireEvent.click(screen.getByRole("button", { name: "Edit Shop Now" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Premium emoji for shop" })).getByRole("button", { name: "Premium emoji 5" }));
    fireEvent.click(screen.getByRole("button", { name: /Save design/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/design", { body: { screens: {
      menu: { text: "Hi {e3}", rows: [[{ ...b("shop", "Shop Now"), icon: 5 }], [b("profile", "My Profile"), b("addbal", "Add Balance")], [b("support", "Support", "blue")]] },
      profile: { text: "Balance: {balance}", rows: profileRows },
    } } });
  });
  it("offers no premium emoji picker while none is saved", () => {
    show();
    expect(screen.queryByRole("group", { name: "Add a premium emoji to the message" })).toBeNull();
    expect(screen.queryByTestId("emoji-library")).toBeNull();
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { draftOf, isStandard, moveItem, previewParts, previewRows, rowsOf, screenProblem, standardDraft, withEmoji, type DesignButton, type DesignData, type DesignScreen } from "@/lib/bot-design";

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

function previewButton(id: string) {
  const button = screen.getByTestId("design-preview").querySelector(`[data-button='${id}']`);
  if (!button) throw new Error(`The preview has no ${id} button`);
  return button;
}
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
  it("resets a screen to the admin's default design when the server sends one, keeping every standard button reachable", () => {
    const mine: DesignScreen = { ...menu, reset_text: "Welcome!", reset_rows: [[b("shop", "Buy now", "blue")]] };
    const d = standardDraft(mine);
    expect(d.text).toBe("Welcome!");
    expect(d.items.map((x) => x.label)).toEqual(["Buy now"]);
    expect(d.hidden.map((x) => x.id)).toEqual(menuRows.flat().map((x) => x.id).filter((id) => id !== "shop"));
    expect(isStandard(mine, d)).toBe(true);
    expect(isStandard(mine, draftOf(mine.default_text, mine.default_rows, mine.default_rows))).toBe(false);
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
    fireEvent.click(previewButton("profile"));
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
    fireEvent.click(previewButton("reseller"));
    expect(screen.getByRole("tab", { name: "Unlock Reseller" }).getAttribute("aria-selected")).toBe("true");
    expect(previewNames()).toEqual(["Unlock Reseller (₹250.00)", "Back ›"]);
  });
  it("opens a product from the Shop preview, shows one button per plan, and lets the plan button's name be changed", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    const shop: DesignScreen = { id: "shop", title: "Shop", note: "Product list.", max_text: 1500, text: "Pick a product:", rows: [[b("back", "Back", "red")]], custom: false, default_text: "Pick a product:", default_rows: [[b("back", "Back", "red")]],
      fields: [], locked: ["back"], opens: { back: "menu" }, sample_rows: [[{ label: "PRODUCT ONE", color: "blue", opens: "product" }]] };
    const productRows = [[b("plan", "{plan} — {price}")], [b("back", "Back", "red")]];
    const product: DesignScreen = { id: "product", title: "Product", note: "Plans of a product.", max_text: 1500, text: "<b>{PRODUCT}</b>\n{plans}", rows: productRows, custom: false, default_text: "<b>{PRODUCT}</b>\n{plans}", default_rows: productRows,
      fields: [{ key: "PRODUCT", help: "the product's name in capital letters", sample: "PRODUCT ONE" }, { key: "plans", help: "the list of plans", sample: "1 Day: ₹35.00" }], locked: ["plan", "back"], opens: { back: "shop" }, sample_rows: [],
      notes: { plan: "One button for every plan." }, needs: { plan: "plan" }, repeat: { plan: [{ plan: "1 Day", price: "₹35.00" }, { plan: "7 Days", price: "₹150.00" }] } };
    show({ ...data, screens: [menu, shop, product] });
    fireEvent.click(screen.getByRole("tab", { name: "Shop" }));
    fireEvent.click(within(screen.getByTestId("design-preview")).getByRole("button", { name: "PRODUCT ONE ›" }));
    expect(screen.getByRole("tab", { name: "Product" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("design-preview-text").textContent).toBe("PRODUCT ONE\n1 Day: ₹35.00");
    expect(previewNames()).toEqual(["1 Day — ₹35.00", "7 Days — ₹150.00", "Back ›"]);
    // The plan button can be renamed but never hidden.
    fireEvent.click(screen.getByRole("button", { name: "Edit {plan} — {price}" }));
    expect(screen.getByTestId("design-note-plan").textContent).toBe("One button for every plan.");
    expect(screen.queryByRole("button", { name: "Hide this button" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Name of plan"), { target: { value: "Buy {plan} for {price}" } });
    expect(previewNames()).toEqual(["Buy 1 Day for ₹35.00", "Buy 7 Days for ₹150.00", "Back ›"]);
    // On a half line the plans sit two by two.
    expect(previewRows(product, [{ ...b("plan", "{plan}"), half: true }, { ...b("back", "Back", "red"), half: true }]).map((row) => row.map((x) => x.values["plan"] ?? x.id))).toEqual([["1 Day", "7 Days"], ["back"]]);
    // Without {plan} every plan would carry the same name, so that is not saved.
    fireEvent.change(screen.getByLabelText("Name of plan"), { target: { value: "Buy now" } });
    fireEvent.click(screen.getByRole("button", { name: /Save design/ }));
    expect(mocks.toast).toHaveBeenCalledWith("Keep {plan} in the name of the Product screen's plan button, so your customers can tell them apart", "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Edit Buy now" }));
    fireEvent.change(screen.getByLabelText("Name of plan"), { target: { value: "🔥 {plan} · {price}" } });
    fireEvent.click(screen.getByRole("button", { name: /Save design/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    const rows: DesignButton[][] = [[b("plan", "🔥 {plan} · {price}")], [b("back", "Back", "red")]];
    expect(mocks.call.mock.calls[0]?.[2]).toEqual(expect.objectContaining({ body: expect.objectContaining({ screens: expect.objectContaining({ product: expect.objectContaining({ rows }) }) }) }));
  });
  it("has one Half line / Full line choice for every product, saved as soon as it is tapped", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ ...data, products_full_line: false });
    const group = within(screen.getByRole("group", { name: "Product button width" }));
    expect(group.getByRole("button", { name: "Half line" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(group.getByRole("button", { name: "Full line" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/design/products-line", { body: { full: true } }));
  });
  // Owner's rule (2026-12-30): Half line or Full line only, the bot owner's choice, and messages are shown as written unless they ask.
  it("offers only Half line and Full line, and the message width, on a server that has them", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ ...data, products_full_line: false, products_layout: "half", wide_messages: false });
    const layout = within(screen.getByRole("group", { name: "Product button width" }));
    expect(layout.queryByRole("button", { name: "Auto" })).toBeNull();
    expect(layout.getByRole("button", { name: "Half line" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(layout.getByRole("button", { name: "Full line" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/design/products-line", { body: { layout: "full" } }));
    const width = within(screen.getByRole("group", { name: "Message width" }));
    expect(width.getByRole("button", { name: "As written" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(width.getByRole("button", { name: "Same as buttons" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/design/wide-messages", { body: { on: true } }));
  });
  it("warns about a name too long to share a line, and not once it has a line of its own", () => {
    show();
    expect(screen.queryByTestId("design-too-wide")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit Add Balance" }));
    fireEvent.change(screen.getByLabelText("Name of addbal"), { target: { value: "Add Balance To Wallet" } });
    expect(screen.getByTestId("design-too-wide").textContent).toMatch(/Add Balance To Wallet/);
    fireEvent.click(within(screen.getByRole("group", { name: "Width" })).getByRole("button", { name: "Full line" }));
    expect(screen.queryByTestId("design-too-wide")).toBeNull();
  });
  it("has one button style for every button of the bot, saved as soon as it is tapped and shown in the preview", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ ...data, button_font: "none" });
    const group = within(screen.getByRole("group", { name: "Button style" }));
    expect(group.getByRole("button", { name: "Normal" }).getAttribute("aria-pressed")).toBe("true");
    expect(group.getByRole("button", { name: "Bold small caps" }).textContent).toBe("𝐏ʀᴏᴅᴜᴄᴛ 𝟏");
    expect(previewNames()[0]).toBe("Shop Now");
    fireEvent.click(group.getByRole("button", { name: "Bold capitals" }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/hosting/bots/b1/ctl/design/button-font", { body: { font: "sans_bold_caps" } }));
    cleanup();
    show({ ...data, button_font: "sans_bold_caps" });
    expect(previewNames()[0]).toBe("𝗦𝗛𝗢𝗣 𝗡𝗢𝗪");
    // The names in the editor stay as the owner typed them.
    fireEvent.click(screen.getByRole("button", { name: "Edit Shop Now" }));
    expect(screen.getByLabelText<HTMLInputElement>("Name of shop").value).toBe("Shop Now");
  });
  it("hides the button style choice on a server that does not have it yet", () => {
    show();
    expect(screen.queryByRole("group", { name: "Button style" })).toBeNull();
  });
  it("lets the owner add a button of their own that opens a link, and saves it with its link", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    show({ ...data, max_links: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Add a link button" }));
    fireEvent.change(screen.getByLabelText("Name of link1"), { target: { value: "Our channel" } });
    // Without a proper link the design is not sent.
    fireEvent.change(screen.getByLabelText("Link of link1"), { target: { value: "t.me/mychannel" } });
    fireEvent.click(screen.getByRole("button", { name: /Save design/ }));
    expect(mocks.toast).toHaveBeenCalledWith('Give the "Our channel" button on the Start menu screen a link that starts with https://', "bad");
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Edit Our channel" }));
    fireEvent.change(screen.getByLabelText("Link of link1"), { target: { value: " https://t.me/mychannel " } });
    expect(previewNames().at(-1)).toBe("Our channel ↗");
    fireEvent.click(screen.getByRole("button", { name: /Save design/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    const rows: DesignButton[][] = [...menuRows, [{ id: "link1", label: "Our channel", color: "blue", url: "https://t.me/mychannel" }]];
    expect(mocks.call.mock.calls[0]?.[2]).toEqual(expect.objectContaining({ body: expect.objectContaining({ screens: expect.objectContaining({ menu: expect.objectContaining({ rows }) }) }) }));
    // A second one fills the allowance; removing one takes it away for good (it is not kept as a hidden button).
    fireEvent.click(screen.getByRole("button", { name: "Add a link button" }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add a link button" }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove this button" }));
    expect(screen.queryByTestId("design-button-link2")).toBeNull();
    expect(screen.queryByText("Hidden buttons")).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add a link button" }).disabled).toBe(false);
  });
  it("offers no link button on a server that does not have them yet", () => {
    show();
    expect(screen.queryByRole("button", { name: "Add a link button" })).toBeNull();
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
    expect(screen.getByLabelText<HTMLTextAreaElement>("Screen message").value).toBe("Hi {e3}");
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

describe("Admin → Bot Hosting → Default design for new bots", () => {
  it("gives a bot owner no remove button on the shared list", () => {
    mocks.emojis = { max: 500, shared: true, bot_username: "raj_keys_bot", admin_tg_id: "8200000001", emojis: [{ n: 100001, id: "111", fallback: "🔥", image: "", mine: false }] };
    show();
    expect(screen.getByTestId("emoji-library").textContent).toMatch(/1 \/ 500/);
    expect(screen.queryByRole("button", { name: "Remove premium emoji 100001" })).toBeNull();
  });
  it("uses the same Design page without premium emojis and saves to the shop's default", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    mocks.data = data; mocks.emojis = { max: 0, bot_username: "", admin_tg_id: "", emojis: [] };
    render(<QueryClientProvider client={new QueryClient()}><DesignTab base="/hosted-bots/default-design" shared /></QueryClientProvider>);
    expect(screen.getByText("Default design for new bots")).toBeTruthy();
    expect(screen.queryByTestId("emoji-library")).toBeNull();
    fireEvent.change(screen.getByLabelText("Screen message"), { target: { value: "Welcome to {shop}" } });
    expect(screen.getByTestId("design-unsaved").textContent).toMatch(/New bots still get the old default/);
    fireEvent.click(screen.getByRole("button", { name: /Save design/ }));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("POST", "/hosted-bots/default-design/ctl/design", expect.objectContaining({ body: expect.objectContaining({ screens: expect.objectContaining({ menu: expect.objectContaining({ text: "Welcome to {shop}" }) }) }) })));
    expect(mocks.toast).toHaveBeenCalledWith("Default design saved. Every bot created from now on starts with it.", "ok");
  });
});

// Mirrors the "Key message" of server/src/bot/design.js: a plain message, no buttons, and {key} must stay.
describe("the key message", () => {
  const keyText = "Paid!\nKey: <code>{key}</code>";
  const key: DesignScreen = { id: "key", title: "Key message", note: "Sent with the key.", max_text: 1500, text: keyText, rows: [], custom: false, default_text: keyText, default_rows: [],
    fields: [{ key: "key", help: "the key the customer bought", sample: "ABCD-1234" }], locked: [], opens: {}, sample_rows: [], no_buttons: true, must: ["key"] };
  it("can be saved without any button, but never without {key}", () => {
    const d = draftOf(key.text, key.rows, key.default_rows);
    expect(screenProblem(key, d)).toBeNull();
    expect(screenProblem(key, { ...d, text: "Thank you!" })).toBe("Keep {key} in the Key message, so your customer still gets it");
  });
  it("shows the message editor and no button editor", () => {
    show({ ...data, screens: [key] });
    expect(screen.getByTestId("design-preview-text").textContent).toBe("Paid!\nKey: ABCD-1234");
    expect(screen.queryByText("🔘 Buttons")).toBeNull();
    expect(screen.queryByText("Add a link button")).toBeNull();
    expect(screen.getByText("This message has no buttons under it.")).toBeTruthy();
  });
});

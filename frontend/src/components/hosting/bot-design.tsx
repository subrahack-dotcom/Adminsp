import { Ic } from "@/components/icon";
import { Ei, em } from "./emoji";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useRef, useState, type CSSProperties } from "react";
import { useAdmin, useAdminQuery } from "@/components/admin/core";
import {
  DESIGN_COLORS, QUICK_EMOJI, designLabel, draftOf, isStandard, moveItem, previewParts, previewRows, screenBody, screenProblem, standardDraft, withEmoji,
  emojiToken, isLinkButton, newLinkButton, tooWide, type BotEmoji, type DesignColor, type DesignData, type DesignItem, type DesignScreen, type ProductLayout, type ScreenDraft,
} from "@/lib/bot-design";
import { BUTTON_FONTS, fontText } from "@/lib/bot-fonts";
import { EmojiGrid, EmojiPic, EmojisCard, useBotEmojis } from "./bot-emojis";
import { Busy, LoadError, Loading, useShopAction } from "./shared";

const shadeOf = (color: DesignColor) => DESIGN_COLORS.find((c) => c.id === (color === "yellow" ? "none" : color))?.shade ?? "#3b4a5a";
const small: CSSProperties = { height: 34, padding: "0 10px", flex: "none" };
// Choices laid out in even columns, so no row ends ragged.
const grid = (columns: number): CSSProperties => ({ display: "grid", gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: 6 });
const LAYOUTS: { id: ProductLayout; label: string; help: string; done: string }[] = [
  { id: "auto", label: "Auto", help: "Short names sit two per row. Long names and products under maintenance get a full line, so nothing is cut off.", done: "Product buttons now arrange themselves" },
  { id: "half", label: "2 per row", help: "Always two products side by side. Long names can be cut off on a phone.", done: "Every product is now on a half line" },
  { id: "full", label: "Full line", help: "Each product has a whole row to itself.", done: "Every product is now on a full line" },
];
// The chosen one of a set of choices is filled in, so it is clear at a glance which is picked.
const choice = (picked: boolean): CSSProperties => ({ textTransform: "none", padding: "8px 12px", fontWeight: 800, ...(picked ? { background: "var(--acc)", borderColor: "var(--acc)", color: "var(--primary-foreground)" } : { opacity: 0.75 }) });

const pill = (label: string, color: DesignColor, key: string, extra: { onClick?: () => void; dim?: boolean; id?: string; icon?: BotEmoji | undefined }) => (
    <button type="button" key={key} disabled={!extra.onClick} onClick={extra.onClick} data-color={color} {...(extra.id ? { "data-button": extra.id } : {})}
      style={{ flex: "1 1 0", minWidth: 0, border: 0, borderRadius: 8, padding: "9px 6px", background: shadeOf(color), color: "#fff", fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        opacity: extra.dim ? 0.55 : 1, cursor: extra.onClick ? "pointer" : "default" }}>{extra.icon ? <><EmojiPic emoji={extra.icon} size={16} />{" "}</> : null}{label}{extra.onClick ? " ›" : ""}</button>);
/** The screen as it will look in Telegram. Tapping a button that leads to another screen of the list opens that screen here. */
function Preview({ screen, draft, emojis, font, known, onOpen }: { screen: DesignScreen; draft: ScreenDraft; emojis: BotEmoji[]; font: string | undefined; known: (id: string) => boolean; onOpen: (id: string) => void }) {
  const emojiOf = (n: number | undefined) => (n ? emojis.find((e) => e.n === n) : undefined);
  const name = (b: ReturnType<typeof previewRows>[number][number]) => designLabel(b).replace(/\{(\w+)\}/g, (all, key: string) => b.values[key] ?? screen.fields.find((f) => f.key === key)?.sample ?? all);
  const rows = previewRows(screen, draft.items);
  const long = tooWide([...screen.sample_rows, ...rows.map((row) => row.map((b) => ({ label: name(b), icon: b.icon })))]);
  return <><div data-testid="design-preview" style={{ background: "#0e1621", borderRadius: 14, padding: 10 }}>
    <div data-testid="design-preview-text" style={{ background: "#182533", color: "#fff", borderRadius: 12, padding: "9px 11px", whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 13.5, lineHeight: 1.4 }}>
      {previewParts(draft.text, screen.fields).map((p, i) => p.emoji ? (() => { const e = emojiOf(p.emoji); return e ? <span key={i} data-emoji={e.n}><EmojiPic emoji={e} size={18} /></span> : null; })() : <span key={i} style={{ fontWeight: p.bold ? 800 : 400, fontStyle: p.italic ? "italic" : "normal",
        textDecoration: [p.underline ? "underline" : "", p.strike ? "line-through" : ""].join(" ").trim() || "none", ...(p.code ? { fontFamily: "monospace", color: "#7ec8f5" } : {}) }}>{p.text}</span>)}
      {draft.text.trim() ? null : "…"}
    </div>
    {screen.sample_rows.map((row, r) => <div key={`s${r}`} style={{ display: "flex", gap: 4, marginTop: 4 }}>{row.map((b, i) => {
      // An example product can be tapped when the server offers its screen for design.
      const target = b.opens && known(b.opens) ? b.opens : "";
      return pill(fontText(b.label, font), b.color, `s${r}-${i}`, target ? { onClick: () => onOpen(target) } : { dim: true });
    })}</div>)}
    {rows.map((row, r) => <div key={r} style={{ display: "flex", gap: 4, marginTop: 4 }}>{row.map((b) => {
      const target = screen.opens[b.id];
      return pill(fontText(name(b), font) + (isLinkButton(b) ? " ↗" : ""), b.color, b.key, { id: b.id, icon: emojiOf(b.icon), ...(target ? { onClick: () => onOpen(target) } : {}) });
    })}</div>)}
  </div>
    {long.length ? <div className="note" data-testid="design-too-wide" style={{ marginTop: 8, color: "var(--warn)" }}>{em("⚠️")} Too long to share a line: {long.slice(0, 4).map((l) => `“${l}”`).join(", ")}{long.length > 4 ? ` and ${long.length - 4} more` : ""}. On a phone these can be cut off or stick out. Shorten the name or give it a full line.</div> : null}
  </>;
}

/** One button in the list: drag it by its handle (or use the arrows), tap Edit to change its name, emoji, colour and width. */
function ButtonRow({ item, index, count, open, locked, note, maxLabel, emojis, onToggle, onChange, onMove, onHide }: {
  // A link button is the owner's own: it has a link to set, and it is removed for good instead of hidden.
  item: DesignItem; index: number; count: number; open: boolean; locked: boolean; note: string | undefined; maxLabel: number; emojis: BotEmoji[];
  onToggle: () => void; onChange: (patch: Partial<DesignItem>) => void; onMove: (to: number) => void; onHide: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const name = item.label.trim() || "Button";
  const link = isLinkButton(item);
  return <div ref={setNodeRef} className="card" data-testid={`design-button-${item.id}`}
    style={{ margin: "0 0 8px", padding: 10, transform: CSS.Translate.toString(transform), transition: transition ?? "none", ...(isDragging ? { opacity: 0.85, zIndex: 5, position: "relative", boxShadow: "0 8px 24px rgba(0,0,0,.45)" } : {}) }}>
    <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0,1fr) auto", gap: 8, alignItems: "center" }}>
      <button type="button" className="ib" aria-label={`Drag ${name}`} title="Hold and drag to move" {...attributes} {...listeners} style={{ ...small, padding: "0 8px", cursor: "grab", touchAction: "none", fontSize: 18 }}>⠿</button>
      <div style={{ minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: 12, flex: "none", background: DESIGN_COLORS.find((c) => c.id === item.color)?.shade }} />
          <b style={{ fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</b>
        </div>
        <div className="note">{link ? "Link button · " : ""}{item.half ? "Half line" : "Full line"}</div>
      </div>
      <div style={{ display: "flex", gap: 4 }}>
        <button type="button" className="ib" style={small} aria-label={`Move ${name} up`} disabled={index === 0} onClick={() => onMove(index - 1)}>↑</button>
        <button type="button" className="ib" style={small} aria-label={`Move ${name} down`} disabled={index === count - 1} onClick={() => onMove(index + 1)}>↓</button>
        <button type="button" className="ib" style={small} aria-label={`Edit ${name}`} aria-expanded={open} onClick={onToggle}>{open ? "Close" : "Edit"}</button>
      </div>
    </div>
    {open ? <div style={{ marginTop: 10 }}>
      <span className="lbl">Button name</span>
      <input className="tx" aria-label={`Name of ${item.id}`} maxLength={maxLabel} value={item.label} placeholder="Button name" onChange={(e) => onChange({ label: e.target.value })} />
      {note ? <div className="note" data-testid={`design-note-${item.id}`} style={{ marginTop: 4 }}>{note}</div> : null}
      {link ? <>
        <span className="lbl">Link</span>
        <input className="tx" aria-label={`Link of ${item.id}`} autoCapitalize="off" autoComplete="off" inputMode="url" maxLength={300} placeholder="https://t.me/yourchannel" value={item.url ?? ""} onChange={(e) => onChange({ url: e.target.value })} />
        <div className="note" style={{ marginTop: 4 }}>Where this button takes your customer: your channel, group, website or any page. It must start with https://</div>
      </> : null}
      <span className="lbl">Emoji before the name</span>
      <div role="group" aria-label="Emoji" style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>{QUICK_EMOJI.map((e) =>
        <button type="button" key={e} className="ib" aria-label={`Use ${e}`} style={{ ...small, padding: "0 8px", fontSize: 17 }} onClick={() => onChange({ label: withEmoji(item.label, e, maxLabel) })}>{e}</button>)}</div>
      <div className="note" style={{ marginTop: 4 }}>Or type any emoji from your keyboard into the name.</div>
      {emojis.length ? <>
        <span className="lbl">Premium emoji before the name</span>
        <EmojiGrid emojis={emojis} picked={item.icon} label={`Premium emoji for ${item.id}`} onPick={(e) => onChange({ icon: item.icon === e.n ? undefined : e.n })} />
        <div className="note" style={{ marginTop: 4 }}>{item.icon ? "Tap the chosen emoji again to take it off." : "Tap one of your saved premium emojis to show it before this button's name."}</div>
      </> : null}
      <span className="lbl">Button color</span>
      <div role="group" aria-label="Button color" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>{DESIGN_COLORS.map((c) => {
        const picked = item.color === c.id;
        return <button type="button" key={c.id} className="chip" aria-pressed={picked} onClick={() => onChange({ color: c.id })}
          style={{ textTransform: "none", padding: "8px 12px", display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 800,
            ...(picked ? { background: c.shade, borderColor: "var(--card)", color: c.id === "yellow" ? "#1a1205" : "#fff", boxShadow: "0 0 0 2px var(--txt)" } : { opacity: 0.65 }) }}>
          {picked ? <Ei of="✓" plain /> : <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: 12, background: c.shade, flex: "none" }} />}{c.label}</button>;
      })}</div>
      {item.color === "yellow" ? <div className="note" style={{ marginTop: 6 }}>Telegram has no yellow button, so a yellow dot is shown before the button's name.</div> : null}
      <span className="lbl">Width</span>
      <div role="group" aria-label="Width" style={{ display: "flex", gap: 8 }}>
        {([[false, "Full line"], [true, "Half line"]] as const).map(([half, label]) => <button type="button" key={label} className="chip" aria-pressed={item.half === half}
          style={choice(item.half === half)} onClick={() => onChange({ half })}>{item.half === half ? em("✓ ") : ""}{label}</button>)}
      </div>
      <div className="note" style={{ marginTop: 6 }}>Two half-line buttons one after the other sit side by side on the same line.</div>
      {locked ? <div className="note" style={{ marginTop: 10 }}>{note ? "This button always stays, so your customers can buy." : "This button always stays, so your customers can go back."}</div>
        : <button type="button" className="ib r" style={{ ...small, marginTop: 10 }} onClick={onHide}>{link ? "Remove this button" : "Hide this button"}</button>}
    </div> : null}
  </div>;
}

function DesignForm({ base, data, shared }: { base: string; data: DesignData; shared: boolean }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [drafts, setDrafts] = useState<Record<string, ScreenDraft>>(() => Object.fromEntries(data.screens.map((s) => [s.id, draftOf(s.text, s.rows, s.default_rows)])));
  const [screenId, setScreenId] = useState(data.screens[0]?.id ?? "");
  const [openId, setOpenId] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  // The default design stays without premium emojis, so its editor offers none.
  const { emojis: saved } = useBotEmojis(base, !shared);
  const emojis = shared ? [] : saved;
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const screen = data.screens.find((s) => s.id === screenId) ?? data.screens[0];
  if (!screen) return <div className="note">Nothing to design yet.</div>;
  // A screen with no draft yet is shown as the bot has it saved, never as a reset would leave it.
  const draftFor = (s: DesignScreen) => drafts[s.id] ?? draftOf(s.text, s.rows, s.default_rows);
  const draft = draftFor(screen);
  const set = (patch: Partial<ScreenDraft>) => setDrafts({ ...drafts, [screen.id]: { ...draft, ...patch } });
  const go = (id: string) => { setScreenId(id); setOpenId(null); };
  const bodyOf = (all: (s: DesignScreen) => ScreenDraft) => ({ screens: Object.fromEntries(data.screens.map((s) => [s.id, screenBody(all(s))])) });
  // Compared with what the server holds, so the note disappears by itself once a save is back.
  // A bot owner's reset goes back to the shop's default design; the admin's own page goes back to the standard one.
  const plain = !shared && data.screens.some((x) => x.reset_text !== undefined) ? "default" : "standard";
  const dirty = JSON.stringify(bodyOf(draftFor)) !== JSON.stringify(bodyOf((s) => draftOf(s.text, s.rows, s.default_rows)));

  // Puts text where the cursor is; with `close`, wraps what is selected.
  function insert(openText: string, close = "") {
    const el = box.current, from = el?.selectionStart ?? draft.text.length, to = el?.selectionEnd ?? draft.text.length;
    const next = `${draft.text.slice(0, from)}${openText}${draft.text.slice(from, to)}${close}${draft.text.slice(to)}`;
    if (next.length > screen!.max_text) return toast(`This message can have at most ${screen!.max_text} characters`, "bad");
    set({ text: next });
  }
  const changeItem = (id: string, patch: Partial<DesignItem>) => set({ items: draft.items.map((b) => (b.id === id ? { ...b, ...patch } : b)) });
  const hide = (id: string) => {
    const gone = draft.items.find((b) => b.id === id); if (!gone) return;
    const { half: _half, ...button } = gone;
    // The owner's own link button is removed for good; one of the bot's buttons is only switched off.
    set({ items: draft.items.filter((b) => b.id !== id), hidden: isLinkButton(gone) ? draft.hidden : [...draft.hidden, button] }); setOpenId(null);
  };
  const unhide = (id: string) => {
    const back = draft.hidden.find((b) => b.id === id); if (!back) return;
    set({ items: [...draft.items, { ...back, half: false }], hidden: draft.hidden.filter((b) => b.id !== id) });
  };
  const dropped = (event: DragEndEvent) => {
    const from = draft.items.findIndex((b) => b.id === event.active.id), to = draft.items.findIndex((b) => b.id === event.over?.id);
    if (from >= 0 && to >= 0) set({ items: moveItem(draft.items, from, to) });
  };
  async function save(all: (s: DesignScreen) => ScreenDraft = draftFor, done = shared ? "Default design saved. Every bot created from now on starts with it." : "Bot design saved. Your bot shows it from now on.") {
    for (const s of data.screens) {
      const problem = screenProblem(s, all(s), data.max_label);
      if (problem) { go(s.id); return toast(problem, "bad"); }
    }
    await act("save", () => call("POST", `${base}/ctl/design`, { body: bodyOf(all) }), done);
  }
  async function resetAll() {
    if (!window.confirm(shared ? "Put every screen of the default design back to the standard design?" : `Put every screen of your bot back to the ${plain} design?`)) return;
    setDrafts(Object.fromEntries(data.screens.map((s) => [s.id, standardDraft(s)]))); setOpenId(null);
    await save(standardDraft, shared ? "New bots start with the standard design again" : `Your bot is back to the ${plain} design`);
  }

  return <>
    <div className="card"><h3>{em(shared ? "🎨 Default design for new bots" : "🎨 Design your bot")}</h3>
      {shared ? <div className="note" style={{ marginBottom: 8 }}>Set how every new bot looks on each screen. A bot gets this design at the moment it is created, and its owner can still change it afterwards. Bots that already exist are not changed by themselves; when an owner resets a screen, it goes back to this design. Nothing is saved until you press <b>Save design</b>.</div>
        : <div className="note" style={{ marginBottom: 8 }}>Change what your customers read and how the buttons look on each screen of your bot. Only the look changes: every button keeps doing its own job. Nothing reaches your bot until you press <b>Save design</b>.</div>}
      <span className="lbl">Screen</span>
      <div role="tablist" aria-label="Screen" style={grid(2)}>{data.screens.map((s) =>
        <button type="button" key={s.id} role="tab" aria-selected={s.id === screen.id} className="chip" style={{ ...choice(s.id === screen.id), whiteSpace: "normal", lineHeight: 1.3, justifyContent: "center", textAlign: "center" }} onClick={() => go(s.id)}>
          {s.title}{isStandard(s, draftFor(s)) ? "" : em(" ✎")}</button>)}</div>
      <div className="note" style={{ marginTop: 8 }}>{screen.note}</div>
    </div>

    <div className="card"><h3><Ic n="eye" /> How it looks: {screen.title}</h3>
      <Preview screen={screen} draft={draft} emojis={emojis} font={data.button_font} known={(id) => data.screens.some((s) => s.id === id)} onOpen={go} />
      <div className="note" style={{ marginTop: 8 }}>{screen.no_buttons ? "This message has no buttons under it." : <>Buttons with › open another screen you can design: tap one to go there.{screen.sample_rows.length ? " The faded buttons are examples of what your bot adds by itself." : ""}</>}</div>
    </div>

    <div className="card"><h3><Ic n="chat" /> Message</h3>
      <textarea ref={box} className="tx" aria-label="Screen message" maxLength={screen.max_text} style={{ minHeight: 170, paddingTop: 10 }} value={draft.text} onChange={(e) => set({ text: e.target.value })} />
      <div className="note" style={{ textAlign: "right", margin: "4px 0 8px" }}>{draft.text.length} / {screen.max_text}</div>
      <button type="button" className="ib" style={small} onClick={() => insert("<b>", "</b>")}><b>B</b>&nbsp; Make bold</button>
      <div className="note" style={{ marginTop: 6 }}>Select some words and press Make bold. Words between &lt;b&gt; and &lt;/b&gt; are shown bold.</div>
      {emojis.length ? <>
        <div className="note" style={{ margin: "10px 0 6px" }}>Tap a premium emoji to add it where your cursor is. It appears in the message as a short code like {emojiToken(emojis[0]?.n ?? 1)}; the picture above shows how it really looks:</div>
        <EmojiGrid emojis={emojis} label="Add a premium emoji to the message" onPick={(e) => insert(emojiToken(e.n))} />
      </> : null}
      {screen.fields.length ? <>
        <div className="note" style={{ margin: "10px 0 6px" }}>Tap a word to add it. Your bot replaces it with the real value:</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{screen.fields.map((f) => <button type="button" key={f.key} className="chip" style={{ textTransform: "none" }} title={f.help} onClick={() => insert(`{${f.key}}`)}>{`{${f.key}}`}</button>)}</div>
        <div className="note" style={{ marginTop: 6 }}>{screen.fields.map((f) => `{${f.key}} = ${f.help}`).join(" · ")}</div>
      </> : null}
    </div>

    {screen.no_buttons ? <div className="card"><h3><Ic n="undo" /> Reset</h3>
      <button type="button" className="ib" style={small} disabled={isStandard(screen, draft)} onClick={() => { set(standardDraft(screen)); setOpenId(null); }}>Put this message back to {plain}</button>
    </div> : <div className="card"><h3><Ic n="tap" /> Buttons</h3>
      <div className="note" style={{ marginBottom: 10 }}>Hold ⠿ and drag a button to its new place, or use the arrows. Press Edit to change its name, emoji, color and width.</div>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={dropped}>
        <SortableContext items={draft.items.map((b) => b.id)} strategy={verticalListSortingStrategy}>
          {draft.items.map((b, i) => <ButtonRow key={b.id} item={b} index={i} count={draft.items.length} open={openId === b.id} locked={screen.locked.includes(b.id)} note={screen.notes?.[b.id]} maxLabel={data.max_label} emojis={emojis}
            onToggle={() => setOpenId(openId === b.id ? null : b.id)} onChange={(patch) => changeItem(b.id, patch)} onMove={(to) => set({ items: moveItem(draft.items, i, to) })} onHide={() => hide(b.id)} />)}
        </SortableContext>
      </DndContext>
      {draft.hidden.length ? <><span className="lbl">Hidden buttons</span>
        {draft.hidden.map((b) => <div className="sw" key={b.id}><div style={{ minWidth: 0 }}><b style={{ opacity: 0.7 }}>{b.label}</b><div className="note">Not shown in your bot</div></div>
          <button type="button" className="ib" style={small} aria-label={`Show ${b.label}`} onClick={() => unhide(b.id)}>Show again</button></div>)}</> : null}
      {data.max_links === undefined ? null : <div style={{ marginTop: 10 }}>
        <button type="button" className="ib" style={small} disabled={!newLinkButton(draft, data.max_links)}
          onClick={() => { const made = newLinkButton(draft, data.max_links ?? 0); if (made) { set({ items: [...draft.items, made] }); setOpenId(made.id); } }}>{em("➕ Add a link button")}</button>
        <div className="note" style={{ marginTop: 4 }}>Add your own button that opens a link (your channel, group or website). Up to {data.max_links} on each screen.</div>
      </div>}
      <button type="button" className="ib" style={{ ...small, marginTop: 10 }} disabled={isStandard(screen, draft)} onClick={() => { set(standardDraft(screen)); setOpenId(null); }}>Put this screen back to {plain}</button>
    </div>}

    <div className={dirty ? "save-bar" : undefined} style={dirty ? { flexDirection: "column", marginBottom: 14 } : { marginBottom: 14 }}>
      {dirty ? <div className="note" data-testid="design-unsaved" style={{ color: "var(--warn)" }}>{shared ? "Not saved yet. New bots still get the old default until you press Save design." : "Not saved yet. Your bot still shows the old design until you press Save design."}</div> : null}
      <button className="btn" disabled={busy !== null} onClick={() => void save()}><Busy on={busy === "save"} text="Saving">{em("💾 Save design")}</Busy></button>
    </div>

    {shared ? null : <h3 style={{ margin: "22px 2px 10px" }}>For the whole bot</h3>}
    {data.products_full_line === undefined && data.wide_messages === undefined ? null : <div className="card"><h3><Ic n="grid" /> Button layout</h3>
      <div className="note">Each choice is saved as soon as you tap it.</div>
      {data.products_layout !== undefined ? <>
        <span className="lbl">Product buttons in your Shop</span>
        <div role="group" aria-label="Product button width" style={grid(3)}>
          {LAYOUTS.map((l) => { const picked = data.products_layout === l.id;
            return <button type="button" key={l.id} className="chip" aria-pressed={picked} disabled={busy !== null || picked} style={choice(picked)}
              onClick={() => void act("line", () => call("POST", `${base}/ctl/design/products-line`, { body: { layout: l.id } }), l.done)}>{picked ? em("✓ ") : ""}{l.label}</button>; })}
        </div>
        <div className="note" style={{ marginTop: 6 }}>{LAYOUTS.find((l) => l.id === data.products_layout)?.help}</div>
      </> : data.products_full_line !== undefined ? <>
        <span className="lbl">Product buttons in your Shop</span>
        <div role="group" aria-label="Product button width" style={grid(2)}>
          {([[false, "Half line"], [true, "Full line"]] as const).map(([full, label]) => { const picked = data.products_full_line === full;
            return <button type="button" key={label} className="chip" aria-pressed={picked} disabled={busy !== null || picked} style={choice(picked)}
              onClick={() => void act("line", () => call("POST", `${base}/ctl/design/products-line`, { body: { full } }), full ? "Every product is now on a full line" : "Every product is now on a half line")}>{picked ? em("✓ ") : ""}{label}</button>; })}
        </div>
        <div className="note" style={{ marginTop: 6 }}>{data.products_full_line ? "Full line: each product has a whole row to itself." : "Half line: two products sit side by side on each row."}</div>
      </> : null}
      {data.wide_messages === undefined ? null : <>
        <span className="lbl">Message width</span>
        <div role="group" aria-label="Message width" style={grid(2)}>
          {([[true, "Same as buttons"], [false, "As written"]] as const).map(([on, label]) => { const picked = data.wide_messages === on;
            return <button type="button" key={label} className="chip" aria-pressed={picked} disabled={busy !== null || picked} style={choice(picked)}
              onClick={() => void act("wide", () => call("POST", `${base}/ctl/design/wide-messages`, { body: { on } }), on ? "Messages are now as wide as their buttons" : "Messages are shown as written")}>{picked ? em("✓ ") : ""}{label}</button>; })}
        </div>
        <div className="note" style={{ marginTop: 6 }}>{data.wide_messages ? "A blank line under each message makes it as wide as its buttons, so the buttons do not stick out." : "A short message stays narrow, and its buttons can stick out beside it."}</div>
      </>}
    </div>}

    {data.button_font === undefined ? null : <div className="card"><h3><Ic n="palette" /> Button style</h3>
      <div className="note" style={{ marginBottom: 8 }}>One letter style for the name of every button in your bot: products, plans and menus. It is saved as soon as you tap it, and your button names stay as you typed them.</div>
      <div role="group" aria-label="Button style" style={grid(2)}>
        {BUTTON_FONTS.filter((f) => !data.button_fonts || data.button_fonts.includes(f.id)).map((f) => { const picked = data.button_font === f.id;
          return <button type="button" key={f.id} className="chip" aria-pressed={picked} aria-label={f.label} title={f.label} disabled={busy !== null || picked} style={choice(picked)}
            onClick={() => void act("font", () => call("POST", `${base}/ctl/design/button-font`, { body: { font: f.id } }), f.id === "none" ? "Your bot's buttons are back to normal letters" : "Every button of your bot now uses this style")}>{picked ? em("✓ ") : ""}{fontText("Product 1", f.id)}</button>; })}
      </div>
      <div className="note" style={{ marginTop: 6 }}>Only English letters and numbers change. Emojis, ₹ and other languages stay as they are.</div>
    </div>}

    {shared ? null : <EmojisCard base={base} />}

    <button type="button" className="ib r" style={{ ...small, marginBottom: 14 }} disabled={busy !== null} onClick={() => void resetAll()}>Reset every screen to the {plain} design</button>
  </>;
}

/**
 * Manage My Shop → Design: the bot owner's own texts and buttons for the screens of their bot. With `shared`, the same page edits
 * the admin's default design for new bots (no premium emojis in it; the shared emoji list is shown below it for the main admin to tidy).
 */
export function DesignTab({ base, shared = false }: { base: string; shared?: boolean }) {
  const q = useAdminQuery<DesignData>(`${base}/ctl/design`);
  if (!q.data) return q.error ? <div className="card"><h3>{em(shared ? "🎨 Default design for new bots" : "🎨 Design your bot")}</h3><LoadError error={q.error} />
    <div className="note" style={{ marginTop: 6 }}>If this stays, the shop's server has not received its latest update yet. The Design page opens once it has.</div></div> : <Loading />;
  return <DesignForm base={base} data={q.data} shared={shared} />;
}

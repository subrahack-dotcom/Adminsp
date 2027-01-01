import { Ic } from "@/components/icon";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState, type Dispatch, type KeyboardEvent, type ReactNode, type SetStateAction } from "react";
import { SaveSwitches, Toggle, sendTogether, useAdmin, useAdminQuery, useSwitches } from "@/components/admin/core";
import { MoveKeysBox, OwnStock, YourStockBox } from "./bot-own-stock";
import { PricePresets } from "./bot-price-presets";
import { EventDiscounts } from "./bot-discounts";
import { em, Ei } from "./emoji";
import { Busy, EmptyBox, LoadError, Loading, PriceMoveTag, priceText, rupee, useShopAction } from "./shared";
import { EmojiPickButton } from "./bot-emojis";
import { LoadBox } from "./bot-load";
import { UserDetailsPage } from "./bot-user-details";
import { boxForPrice, boxForTypedPrice, marginBox, planPrice, priceBox, priceBoxValue, readBox, type PlanBox } from "@/lib/bot-margins";
import { planProblem, typedPrice } from "@/lib/own-stock";
import type { Margin } from "@/lib/margins";
import { DESIGN_COLORS } from "@/lib/bot-design";

// margin / reseller_margin come from a server that prices a bot by margin, for every plan with a cost; an older server sends none and the margin is worked out from the price.
// own: sold only from the bot owner's own keys, at a plain price: custom = a plan they added to a shop product, left = the shop no longer has it.
type ShopPlan = { own?: boolean; custom?: boolean; left?: boolean; id: string; duration: string; price: number; reseller_price: number; visible: boolean; cost: number; sold: number; stock?: number; default_reseller?: number; change?: string; margin?: Margin | null; reseller_margin?: Margin | null };
type PlanDraft = [PlanBox, PlanBox];
type Drafts = Record<string, PlanDraft>;
// fresh: new from the shop, put into the bot hidden until its owner shows it.
// name is what the bot shows; shop_name is the shop's own name and color the button color (both from a server that knows product_look).
// left: the shop no longer has the product; it is sold from own stock alone.
type ShopProduct = { pid: string; name: string; shop_name?: string; color?: string; own?: boolean; left?: boolean; fresh?: boolean; change?: string; emoji_id: string; disabled: boolean; maintenance: boolean; stock_out: boolean; hidden?: boolean; plans: ShopPlan[] };
// key_history comes from a server that knows "Your stock"; an older server sends none and the button stays away.
// product_look comes from a server that lets the owner rename and recolor a product in their bot; an older server sends none and the boxes stay away.
// all_colors / all_color come from a server with one button color for every product; an older server colors each product by itself.
type ProductLook = { max_name: number; colors: string[]; all_colors?: string[]; all_color?: string };
// own_plans comes from a server that takes a plan of the owner's own on a shop product; an older server sends none and the form stays away.
type Products = { key_history?: boolean; own_plans?: boolean; product_look?: ProductLook; products: ShopProduct[] };
type Category = { id: string; name: string; emoji_id: string; pids: string[]; count: number };
type Categories = { mode: boolean; max: number; other: { name: string; emoji_id: string }; products: { pid: string; name: string; visible: boolean }[]; categories: Category[] };
type BotUser = { user_id: string; name: string; username: string; wallet_inr: number; is_reseller: boolean; is_banned: boolean; phone?: string };
const showEmoji = (value: string) => value.replace(/^unicode:/, "");
const norm = (value: string) => value.toLowerCase();
const numInput = { type: "number", min: 0, step: "any", inputMode: "decimal" } as const;

/* ---------------- Products ---------------- */
type Waiting = { id: string; item: string; user_id: string; price: number; guild_id: string; state: string; date: string };
/** Orders the Real Admin Shop left without a clear answer. Shown only when there are some; the bot owner checks their Real Admin Shop account and decides. */
function WaitingOrders({ base }: { base: string }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const q = useAdminQuery<{ orders: Waiting[] }>(`${base}/ctl/waiting`);
  const [keys, setKeys] = useState<Record<string, string>>({});
  if (!q.data?.orders.length) return null;
  return <div className="card" style={{ marginBottom: 12 }}><h3><Ic n="wait" /> Waiting orders</h3>
    <div className="note" style={{ marginBottom: 8 }}>The Real Admin Shop gave no clear answer for these. The customer has paid and is waiting. Check the order in your Real Admin Shop account, then give the key or refund.</div>
    {q.data.orders.map((o) => <div key={o.id} style={{ borderTop: "1px solid var(--line)", padding: "10px 0" }}>
      <b style={{ fontSize: 13 }}>{o.item}</b><div className="note">user {o.user_id} · {rupee(o.price)} · {o.date.slice(0, 16)}{o.guild_id ? ` · Guild ${o.guild_id}${o.state ? ` · ${o.state}` : ""}` : ""}</div>
      {o.guild_id ? null : <input className="tx" style={{ height: 38, marginTop: 6 }} placeholder="Paste the key" aria-label={`Key for ${o.item}`} autoComplete="off" value={keys[o.id] ?? ""} onChange={(e) => setKeys({ ...keys, [o.id]: e.target.value })} />}
      <div className="row" style={{ marginTop: 6, gap: 6 }}>
        <button className="ib g" style={{ height: 36 }} disabled={busy !== null} onClick={() => {
          const key = (keys[o.id] ?? "").trim(); if (!o.guild_id && !key) return toast("Paste the key first", "bad");
          void act(`ok-${o.id}`, () => call("POST", `${base}/ctl/waiting/${o.id}`, { body: o.guild_id ? { action: "complete" } : { action: "complete", key } }), "Delivered to the customer");
        }}><Busy on={busy === `ok-${o.id}`}>{o.guild_id ? "Mark done" : "Give key"}</Busy></button>
        <button className="ib r" style={{ height: 36 }} disabled={busy !== null} onClick={() => { if (window.confirm("Refund this customer? Do this only if the Real Admin Shop did not charge you.")) void act(`no-${o.id}`, () => call("POST", `${base}/ctl/waiting/${o.id}`, { body: { action: "refund" } }), "Refunded to the customer"); }}><Busy on={busy === `no-${o.id}`}>Refund</Busy></button>
      </div></div>)}
  </div>;
}
/** A plan from the shop is priced by margin: the owner's cost + a margin in rupees. The owner's own products have no cost and take a plain price. */
const byMargin = (p: ShopProduct, x: ShopPlan) => !p.own && !x.own && x.cost > 0;
const saved = (p: ShopProduct, x: ShopPlan): PlanDraft => (byMargin(p, x) ? [marginBox(x.margin, x.price, x.cost), marginBox(x.reseller_margin, x.reseller_price, x.cost)] : [priceBox(x.price), priceBox(x.reseller_price)]);
const same = (a: PlanDraft, b: PlanDraft) => JSON.stringify(a) === JSON.stringify(b);
const money = (rupees: number) => +rupees.toFixed(2);
/** One box of a plan: its title, the amount in rupees, and under it what it gives. */
function PlanCell({ title, label, lead, value, onChange, children }: { title: string; label: string; lead: string; value: string; onChange: (value: string) => void; children: ReactNode }) {
  return <label className="mcell"><span className="mcell-t">{title}</span>
    <span className="mcell-in"><span aria-hidden="true">{lead}</span><input className="tx" {...numInput} placeholder="0" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} /></span>
    {children}</label>;
}
/** One margin in rupees and the selling price it gives at the owner's cost now. Either box can be typed: the other one fills in by itself. */
function MarginCell({ title, label, cost, box, empty, onChange }: { title: string; label: string; cost: number; box: PlanBox; empty: string; onChange: (next: PlanBox) => void }) {
  // What was typed in the selling price box, shown only while the margin and cost are still the ones it made: a margin changed
  // from elsewhere (default reseller price, a preset, Save) shows its own price again.
  const [typed, setTyped] = useState<{ text: string; cost: number; made: string } | null>(null);
  const price = planPrice(cost, box), below = Number(box.value) < 0;
  const kept = typed && typed.cost === cost && typed.made === JSON.stringify(box) ? typed.text : null;
  return <div className="mcell">
    <PlanCell title={title} label={label} lead="+₹" value={box.value} onChange={(value) => { setTyped(null); onChange({ ...box, value }); }}>{null}</PlanCell>
    <PlanCell title="Selling price" label={label.replace(/margin$/, "selling price")} lead="₹" value={kept ?? (price === null ? "" : priceBoxValue(price))}
      onChange={(value) => { const next = boxForTypedPrice(value, cost); setTyped({ text: value, cost, made: JSON.stringify(next) }); onChange(next); }}>{null}</PlanCell>
    <span className="mcell-p" data-testid="margin-price" style={below ? { color: "var(--bad)" } : undefined}>{price === null ? (box.value.trim() ? (below ? `Below your cost ${rupee(cost)}` : "Check the margin") : empty) : <>Sells at <b>{rupee(price)}</b></>}</span>
  </div>;
}
type CardProps = {
  base: string; product: ShopProduct; open: boolean; onToggle: (pid: string, open: boolean) => void; stockOn: boolean;
  draft: Drafts; setDraft: Dispatch<SetStateAction<Drafts>>; look?: ProductLook | undefined; ownPlans: boolean;
};
/** A plan of the owner's own on a product from the shop: a plain price, sold only from the keys they upload. */
function OwnPlanForm({ base, product: p }: { base: string; product: ShopProduct }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [add, setAdd] = useState({ label: "", price: "", reseller: "" });
  async function addPlan() {
    const problem = planProblem(add.label, add.price, add.reseller) ?? (p.plans.some((x) => norm(x.duration.trim()) === norm(add.label.trim())) ? "This product already has a plan with this name" : null);
    if (problem) return toast(problem, "bad");
    if (await act("own-plan", () => call("POST", `${base}/ctl/products/${p.pid}/plans`, { body: { label: add.label.trim(), price: typedPrice(add.price), reseller_price: typedPrice(add.reseller) } }), "Plan added. Now add its keys.")) setAdd({ label: "", price: "", reseller: "" });
  }
  return <div data-testid="own-plan-form" style={{ paddingTop: 14, borderTop: "1px solid var(--line)" }}>
    <span className="lbl" style={{ marginTop: 0 }}>Add your own plan</span>
    <div className="note" style={{ marginBottom: 8 }}>This plan is sold only from <b>your own stock</b>, never from the shop. Add its keys with <b>Your stock</b> after you add the plan.</div>
    <input className="tx" style={{ height: 38 }} placeholder="Plan name, like 3 Days" aria-label={`Own plan name for ${p.name}`} maxLength={60} autoComplete="off" value={add.label} onChange={(e) => setAdd({ ...add, label: e.target.value })} />
    <div className="row" style={{ marginTop: 6, gap: 6 }}>
      <input className="tx" {...numInput} style={{ height: 38 }} placeholder="User ₹" aria-label={`Own plan user price for ${p.name}`} value={add.price} onChange={(e) => setAdd({ ...add, price: e.target.value })} />
      <input className="tx" {...numInput} style={{ height: 38 }} placeholder="Reseller ₹" aria-label={`Own plan reseller price for ${p.name}`} value={add.reseller} onChange={(e) => setAdd({ ...add, reseller: e.target.value })} />
      <button className="ib g" style={{ flex: "none", height: 38, padding: "0 12px" }} disabled={busy !== null} onClick={() => void addPlan()}><Busy on={busy === "own-plan"}>Add plan</Busy></button></div>
  </div>;
}
/** The inside of an open product: built only while the product is open, so a long list stays light. */
/** The button colors on offer as chips; the chosen one is filled in and ticked. */
function ColorChips({ label, offered, color, disabled, onPick }: { label: string; offered: string[]; color: string; disabled: boolean; onPick: (color: string) => void }) {
  return <div role="group" aria-label={label} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>{DESIGN_COLORS.filter((c) => offered.includes(c.id)).map((c) => {
    const picked = color === c.id;
    return <button type="button" key={c.id} className="chip" aria-pressed={picked} disabled={disabled} onClick={() => { if (!picked) onPick(c.id); }}
      style={{ textTransform: "none", padding: "8px 12px", display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 800,
        ...(picked ? { background: c.shade, borderColor: "var(--card)", color: c.id === "yellow" ? "#1a1205" : "#fff", boxShadow: "0 0 0 2px var(--txt)" } : { opacity: 0.65 }) }}>
      {picked ? <Ei of="✓" plain /> : <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: 12, background: c.shade, flex: "none" }} />}{c.id === "none" ? "Default" : c.label}</button>;
  })}</div>;
}
/** One button color for every product of the bot. Until one is picked, a product may still have a color of its own from before. */
function AllColorBox({ base, look, products }: { base: string; look: ProductLook; products: ShopProduct[] }) {
  const { call } = useAdmin();
  const { act, busy } = useShopAction();
  const color = look.all_color || (products.every((p) => (p.color ?? "blue") === "blue") ? "blue" : "");
  return <div className="card" data-testid="all-color" style={{ marginBottom: 12 }}>
    <span className="lbl" style={{ marginTop: 0 }}>Product button color</span>
    <ColorChips label="Color of all product buttons" offered={look.all_colors ?? []} color={color} disabled={busy !== null}
      onPick={(c) => void act("all-color", () => call("POST", `${base}/ctl/products/color`, { body: { color: c } }), "Color saved for all products")} />
    <div className="note" style={{ marginTop: 6 }}>Every product button in your bot uses this one color, new products too. A product under maintenance is always red.</div>
  </div>;
}
/** The owner's own name and button color for a product, in their bot only. The shop's product is not changed, so loading products,
 *  margins and orders work the same under any name. An empty name puts the shop's name back. */
function ProductLookBox({ base, product: p, look }: { base: string; product: ShopProduct; look: ProductLook }) {
  const { call } = useAdmin();
  const { act, busy } = useShopAction();
  const shopName = p.shop_name ?? p.name, renamed = p.name !== shopName, color = p.color ?? "blue";
  const [name, setName] = useState(renamed ? p.name : "");
  const send = (key: string, body: object, done: string) => act(key, () => call("POST", `${base}/ctl/products/${p.pid}/look`, { body }), done);
  return <div data-testid="product-look" style={{ paddingTop: 14, borderTop: "1px solid var(--line)" }}>
    <span className="lbl" style={{ marginTop: 0 }}>Name in your bot</span>
    <div className="pemoji" style={{ gridTemplateColumns: "minmax(0, 1fr) auto", paddingTop: 0, borderTop: 0 }}>
      <input className="tx" maxLength={look.max_name} placeholder={shopName} aria-label={`Name of ${shopName} in your bot`} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      <button className="ib" disabled={busy !== null} onClick={() => void send("name", { name: name.trim() }, name.trim() ? "Name saved" : "Shop name is back")}><Busy on={busy === "name"}>Save name</Busy></button></div>
    <div className="note" style={{ marginTop: 6 }}>{renamed ? <>The shop calls this product <b>{shopName}</b>. </> : null}Only the name your customers see changes. Prices, margins, loading from the shop and orders work as before. Leave it empty to use the shop's name.</div>
    {look.all_colors ? null : <><span className="lbl">Button color</span>
      <ColorChips label={`Button color of ${p.name}`} offered={look.colors} color={color} disabled={busy !== null} onPick={(c) => void send("color", { color: c }, "Color saved")} />
      <div className="note" style={{ marginTop: 6 }}>{color === "yellow" ? "Telegram has no yellow button, so a yellow dot is shown before the name. " : ""}A product under maintenance is always red.</div></>}
  </div>;
}
function ProductBody({ base, product: p, draft, setDraft, stockOn, look, ownPlans }: Pick<CardProps, "base" | "product" | "draft" | "setDraft" | "stockOn" | "look" | "ownPlans">) {
  const { call, toast, openModal } = useAdmin();
  const { act, busy } = useShopAction();
  const [emoji, setEmoji] = useState(showEmoji(p.emoji_id));
  const dirty = p.plans.some((x) => draft[x.id]);
  const margins = p.plans.some((x) => byMargin(p, x));
  const set = (x: ShopPlan, at: 0 | 1, next: PlanBox) => setDraft((old) => { const d = old[x.id] ?? saved(p, x); return { ...old, [x.id]: at ? [d[0], next] : [next, d[1]] }; });
  const forget = () => setDraft((old) => Object.fromEntries(Object.entries(old).filter(([id]) => !p.plans.some((x) => x.id === id))));
  // Save: every changed plan of this product in one go.
  async function savePrices() {
    const changed = p.plans.filter((x) => { const d = draft[x.id]; return d && !same(d, saved(p, x)); });
    if (!changed.length) { forget(); return toast("No changes to save", "ok"); }
    const bodies: [string, object][] = [];
    for (const x of changed) {
      const d = draft[x.id] ?? saved(p, x);
      if (!byMargin(p, x)) { bodies.push([x.id, { price: Number.parseFloat(d[0].value) || 0, reseller_price: Number.parseFloat(d[1].value) || 0 }]); continue; }
      const margin = readBox(d[0]), reseller = readBox(d[1]);
      if (margin === "bad" || reseller === "bad") return toast(`${x.duration}: enter a margin of 0 or more in rupees. A selling price cannot be below your cost.`, "bad");
      // A server that prices by margin takes the two margins (an empty box = none); an older one takes the prices they give.
      bodies.push([x.id, x.margin !== undefined ? { margin, reseller_margin: reseller }
        : { price: margin ? money(x.cost + margin.value) : 0, reseller_price: reseller ? money(x.cost + reseller.value) : 0 }]);
    }
    const ok = await act("prices", async () => {
      for (const [id, body] of bodies) await call("POST", `${base}/ctl/plans/${id}`, { body });
    }, `${changed.length} plan${changed.length > 1 ? "s" : ""} saved`);
    if (ok) forget();
  }
  const flag = (key: "maintenance" | "stock_out" | "hidden", on: boolean, onText: string, offText: string) =>
    <button className={on ? "ib r" : "ib "} disabled={busy !== null} onClick={() => void act(key, () => call("POST", `${base}/ctl/products/${p.pid}/flags`, { body: { [key]: !on } }), "Saved")}>{em(on ? onText : offText)}</button>;
  return <div className="pbody">
    {p.fresh ? <div className="note pnew">{em("🆕")} <b>New from the shop.</b> Set your margin or selling price below and save, then tap <b>Hidden</b> to show it in your bot.</div>
      : p.hidden ? <div className="note">{em("🙈")} This product is hidden: customers do not see it in your bot. Its prices are kept. Tap Hidden to show it again.</div> : null}
    {p.left ? <div className="note">{em("📦")} The main shop no longer has this product. Your bot sells it only from <b>your own stock</b>. A plan with no key left is not shown to customers until you add keys.</div> : null}
    {p.disabled ? <div className="note">{em("🛠")} This product is switched off in the main shop, so your bot shows it as under maintenance until it is back.</div> : null}
    <div className="pflags">{p.disabled ? null : flag("maintenance", p.maintenance, "🛠 Maintenance ON", "🛠 Maintenance off")}{flag("stock_out", p.stock_out, "📭 Out of stock", "📦 In stock")}{typeof p.hidden === "boolean" ? flag("hidden", p.hidden, "🙈 Hidden", "👁 Hide") : null}</div>
    {/* What the bot shows (name, emoji) comes first, so it is reached without scrolling past the plans. */}
    {look ? <ProductLookBox base={base} product={p} look={look} /> : null}
    <div className="pemoji"><input className="tx" placeholder="An emoji, or tap the star" aria-label={`Emoji for ${p.name}`} value={emoji} autoComplete="off" onChange={(e) => setEmoji(e.target.value)} />
      <EmojiPickButton base={base} onPick={(e) => setEmoji(e.id)} />
      <button className="ib" disabled={busy !== null} onClick={() => void act("emoji", () => call("POST", `${base}/ctl/products/${p.pid}/emoji`, { body: { emoji_id: emoji.trim() } }), "Emoji saved")}><Busy on={busy === "emoji"}>Save emoji</Busy></button></div>
    <div>{p.plans.map((x) => { const d = draft[x.id] ?? saved(p, x), name = `${p.name} ${x.duration}`; return <div className="plan" key={x.id}>
      <div className="plan-h"><b>{x.duration}</b><span className={`tag ${x.visible ? "g" : "r"}`}>{x.visible ? "Live" : "Hidden"}</span>{x.custom ? <span className="tag p">Own stock only</span> : x.left ? <span className="tag p">Left main shop</span> : null}{x.change ? <PriceMoveTag change={x.change} /> : null}</div>
      <div className="note">{p.own || x.own ? `${x.stock ?? 0} in stock · ` : <>Your cost <b data-testid="original-price" aria-label={`${name} original price`} style={{ color: "var(--warn)" }}>{rupee(x.cost)}</b> · </>}sold {x.sold}{(x.default_reseller ?? 0) > 0 ? ` · default reseller ${rupee(x.default_reseller ?? 0)}` : ""}</div>
      <div className="mrow">{byMargin(p, x) ? <>
        <MarginCell title="User margin" label={`${name} user margin`} cost={x.cost} box={d[0]} empty="Not on sale" onChange={(next) => set(x, 0, next)} />
        <MarginCell title="Reseller margin" label={`${name} reseller margin`} cost={x.cost} box={d[1]} empty="Same as user price" onChange={(next) => set(x, 1, next)} /></> : <>
        <PlanCell title="User price" label={`${name} user price`} lead="₹" value={d[0].value} onChange={(value) => set(x, 0, { ...d[0], value })}><span className="mcell-p">{d[0].value.trim() ? "What a customer pays" : "Not on sale"}</span></PlanCell>
        <PlanCell title="Reseller price" label={`${name} reseller price`} lead="₹" value={d[1].value} onChange={(value) => set(x, 1, { ...d[1], value })}><span className="mcell-p">{d[1].value.trim() ? "What a reseller pays" : "Same as user price"}</span></PlanCell></>}</div>
      {/* Your stock: on every plan that delivers a key, the owner's own or the shop's. */}
      {stockOn && typeof x.stock === "number" ? <button className={x.stock ? "ib g" : "ib"} style={{ marginTop: 10, fontSize: 12 }} aria-label={`Your stock for ${name}`}
        onClick={() => openModal(<YourStockBox base={base} product={{ id: p.pid, name: p.name, plans: [] }} plan={{ id: x.id, label: x.duration, price: x.price, stock: x.stock ?? 0, sold: x.sold }} own={Boolean(p.own || x.own)} />)}>{em("📦")} Your stock · {x.stock}</button> : null}
      {x.custom || x.left ? <div className="row" style={{ marginTop: 6, gap: 6 }}>
        {x.left && x.stock ? <button className="ib" style={{ height: 34 }} aria-label={`Move keys of ${name}`} onClick={() => openModal(<MoveKeysBox base={base} from={{ id: x.id, product: p.shop_name ?? p.name, label: x.duration, stock: x.stock ?? 0 }} />)}>Move keys</button> : null}
        <button className="ib r" style={{ height: 34 }} aria-label={`Remove plan ${name}`} disabled={busy !== null} onClick={() => { if (window.confirm(`Remove the plan "${x.duration}" from your bot?${x.stock ? ` Its ${x.stock} unsold key${x.stock === 1 ? "" : "s"} will be deleted too.` : ""} Keys already delivered stay with the customers.`)) void act(`del-${x.id}`, () => call("DELETE", `${base}/ctl/own/plans/${x.id}`), "Plan removed"); }}><Busy on={busy === `del-${x.id}`}>Remove plan</Busy></button></div> : null}
    </div>; })}</div>
    <button className="btn" style={{ marginTop: 4 }} disabled={busy !== null} onClick={() => void savePrices()}><Busy on={busy === "prices"}>{em("💾")} {margins ? "Save margins" : "Save prices"}{dirty ? <> <b>•</b></> : null}</Busy></button>
    {ownPlans && (!p.own || p.left) ? <OwnPlanForm base={base} product={p} /> : null}
  </div>;
}
// A card is drawn again only when its own product, its open state or one of its own typed boxes changed: typing in one product leaves the rest alone.
const ProductCard = memo(function ProductCard({ base, product: p, open: shown, onToggle, draft, setDraft, stockOn, look, ownPlans }: CardProps) {
  const live = p.plans.filter((x) => x.visible).length, hidden = p.plans.length - live;
  return <details className="card pcard" style={{ padding: 0 }} open={shown}>
    <summary aria-expanded={shown} onClick={(e) => { e.preventDefault(); onToggle(p.pid, !shown); }}>
      <span style={{ minWidth: 0 }}><b style={{ fontSize: 15 }}>{p.name}</b>{p.fresh ? <> <span className="tag g">New</span></> : null}{p.own ? <> <span className="tag p">{p.left ? "Left main shop" : "My own"}</span></> : null}{p.change ? <> <PriceMoveTag change={p.change} /></> : null}<span className="note" style={{ display: "block" }}>{p.plans.length} plan{p.plans.length === 1 ? "" : "s"} · {live} live{hidden ? ` · ${hidden} hidden` : ""}{p.hidden ? em(" · 🙈 hidden from bot") : ""}{p.maintenance ? em(" · 🛠 maintenance") : ""}{p.stock_out ? em(" · 📭 out of stock") : ""}{p.shop_name && p.shop_name !== p.name ? ` · shop name ${p.shop_name}` : ""}</span></span>
      <span className="note">▾</span></summary>
    {shown ? <ProductBody base={base} product={p} draft={draft} setDraft={setDraft} stockOn={stockOn} look={look} ownPlans={ownPlans} /> : null}
  </details>;
}, (a, b) => a.base === b.base && a.product === b.product && a.open === b.open && a.stockOn === b.stockOn && a.look === b.look && a.ownPlans === b.ownPlans && a.onToggle === b.onToggle
  && a.product.plans.every((x) => a.draft[x.id] === b.draft[x.id]));
export function ProductsTab({ base }: { base: string }) {
  const q = useAdminQuery<Products>(`${base}/ctl/products`);
  const [search, setSearch] = useState("");
  // The list follows the typed word a moment later, so typing never waits for it.
  const term = norm(useDeferredValue(search)).trim();
  // Owner's rule (2026-12-27): a product is closed until it is tapped; a search only narrows the list and opens nothing.
  const [open, setOpen] = useState<Set<string>>(new Set());
  // Typed but not yet saved prices; kept while searching.
  const [draft, setDraft] = useState<Drafts>({});
  const { openModal, call } = useAdmin();
  const { act, busy } = useShopAction();
  const onToggle = useCallback((pid: string, isOpen: boolean) => setOpen((old) => { const next = new Set(old); if (isOpen) next.add(pid); else next.delete(pid); return next; }), []);
  const all = q.data?.products;
  // Products new from the shop come first, so the owner sees what waits for a margin.
  const rows = useMemo(() => {
    const found = term ? (all ?? []).filter((p) => norm(p.name).includes(term) || norm(p.shop_name ?? "").includes(term) || p.plans.some((x) => norm(x.duration).includes(term))) : all ?? [];
    return found.toSorted((a, b) => Number(b.fresh === true) - Number(a.fresh === true));
  }, [all, term]);
  if (!q.data || !all) return q.error ? <LoadError error={q.error} /> : <Loading />;
  const fresh = all.filter((p) => p.fresh).length;
  // Plans the shop gave a default bot reseller price; an older server sends none and the button stays away.
  const withDefault = all.flatMap((p) => p.plans.map((x) => ({ p, x }))).filter(({ x }) => (x.default_reseller ?? 0) > 0);
  async function applyDefault() {
    if (!window.confirm(`Set the reseller price of ${withDefault.length} plan${withDefault.length === 1 ? "" : "s"} to the shop's default? Reseller prices you typed for them are replaced. User prices stay.`)) return;
    const ok = await act("reseller-default", () => call("POST", `${base}/ctl/products/reseller-default`, { body: {} }), "Default reseller prices set");
    // A reseller price typed but not saved must not put the old number back on the next Save.
    if (ok) setDraft((old) => {
      const next: Drafts = {};
      for (const [id, d] of Object.entries(old)) { const f = withDefault.find(({ x }) => x.id === id); next[id] = f ? [d[0], byMargin(f.p, f.x) ? boxForPrice(f.x.default_reseller ?? 0, f.x.cost) : priceBox(f.x.default_reseller)] : d; }
      return next;
    });
  }
  return <>
    <WaitingOrders base={base} />
    <div className="note" style={{ marginBottom: 10 }}>Your bot sells each plan at <b>your cost + your margin</b>. Open a product and type a <b>User margin</b> and a <b>Reseller margin</b> in rupees on each plan; the selling price is shown under the box and moves by itself when your cost changes. An empty User margin keeps the plan <b>off sale</b> (0 sells at your cost). Your own uploaded products take a plain price.</div>
    {fresh ? <div className="note pnew" data-testid="new-products" style={{ marginBottom: 12 }}>{em("🆕")} <b>{fresh} new product{fresh === 1 ? "" : "s"}</b> from the shop {fresh === 1 ? "is" : "are"} waiting, hidden from your customers. Open {fresh === 1 ? "it" : "each"}, set your margins, then tap <b>Hidden</b> to show it.</div> : null}
    <button className="btn" style={{ margin: "0 0 6px" }} onClick={() => openModal(<LoadBox base={base} />)}>{em("📦")} Load products from shop</button>
    <div className="note" style={{ marginBottom: 12 }}>Opens the list of every product from the API whose key you set in Payment. Choose the ones to load, or all of them: each plan with no price yet is set to the shop's default price (where the shop has set one; otherwise it stays off sale until you add a margin), a price you set yourself stays (it is only raised to your cost if it fell below it), and the product goes into the shop's default category by itself.</div>
    {withDefault.length ? <div data-testid="reseller-default" style={{ marginBottom: 12 }}>
      <button className="btn ghost" style={{ margin: "0 0 6px" }} disabled={busy !== null} onClick={() => void applyDefault()}><Busy on={busy === "reseller-default"}>{em("🏷")} Use default reseller price</Busy></button>
      <div className="note">Sets the reseller price of every plan to the default the shop gives it ({withDefault.length} plan{withDefault.length === 1 ? "" : "s"}), in one tap. You can still type your own reseller price for any plan afterwards.</div></div> : null}
    <PricePresets base={base} unsaved={Object.keys(draft).length > 0} onUsed={() => setDraft({})} />
    <EventDiscounts base={base} products={all.filter((p) => !p.hidden).map((p) => ({ pid: p.pid, name: p.name, plans: p.plans.map((pl) => ({ price: pl.price, cost: pl.cost, own: pl.own })) }))} />
    <OwnStock base={base} />
    <div className="sec">All products in your bot</div>
    {q.data.product_look?.all_colors ? <AllColorBox base={base} look={q.data.product_look} products={all} /> : null}
    <div className="inp" style={{ marginBottom: 12 }}><input placeholder="Search product or plan…" aria-label="Search product or plan" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
    <div>{rows.length ? rows.map((p) => <ProductCard key={p.pid} base={base} product={p} stockOn={q.data?.key_history === true} look={q.data?.product_look} ownPlans={q.data?.own_plans === true} open={open.has(p.pid)} draft={draft} setDraft={setDraft} onToggle={onToggle} />)
      : all.length ? <EmptyBox title="No product found">Try a different word.</EmptyBox> : <EmptyBox title="No products yet">The shop has no products for you right now.</EmptyBox>}</div>
  </>;
}

/* ---------------- Categories ---------------- */
function ProductPicker({ base, categoryId }: { base: string; categoryId: string }) {
  const { call, closeModal } = useAdmin();
  // Keys are product ids; sent one at a time because a product can only sit in one of the bot's categories.
  const switches = useSwitches((changes) => sendTogether(changes.map(([pid, on]) => () => call("POST", `${base}/ctl/categories/${categoryId}/products`, { body: { pid, on } }))));
  const q = useAdminQuery<Categories>(`${base}/ctl/categories`);
  const [search, setSearch] = useState("");
  const cat = q.data?.categories.find((c) => c.id === categoryId);
  if (!q.data || !cat) return <Loading />;
  const term = search.trim().toLowerCase(), products = q.data.products;
  const shown = products.filter((p) => !term || p.name.toLowerCase().includes(term));
  return <>
    <h3>{cat.name}</h3><input className="tx" placeholder="Search products" aria-label="Search products" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
    <div className="note" style={{ margin: "6px 0" }}>{cat.pids.length} selected · showing {shown.length} of {products.length} products</div>
    <div style={{ maxHeight: "52vh", overflow: "auto" }}>{products.length ? shown.map((p) => { const on = cat.pids.includes(p.pid); return <div className="sw" style={{ marginBottom: 4 }} key={p.pid}>
      <div style={{ minWidth: 0 }}><b style={{ fontSize: 13 }}>{p.name}</b>{p.visible ? null : <div className="note">No price yet - customers do not see it</div>}</div>
      <Toggle label={p.name} {...switches.bind(p.pid, on)} /></div>; })
      : <div className="note">You have no products yet.</div>}</div>
    <SaveSwitches switches={switches} />
    <button className="btn" style={{ margin: "10px 0 0" }} onClick={closeModal}>Done</button>
  </>;
}
function CategoryBox({ base, category }: { base: string; category: Category }) {
  const { call, openModal } = useAdmin();
  const { act, busy } = useShopAction();
  const [emoji, setEmoji] = useState(showEmoji(category.emoji_id));
  const [name, setName] = useState(category.name);
  return <div className="cbox"><div className="r1"><input className="tx em" data-f="emoji" placeholder="Emoji" aria-label="Category emoji" value={emoji} autoComplete="off" onChange={(e) => setEmoji(e.target.value)} /><EmojiPickButton base={base} onPick={(e) => setEmoji(e.id)} />
    <input className="tx" data-f="name" value={name} maxLength={30} placeholder="Category name" aria-label="Category name" onChange={(e) => setName(e.target.value)} /></div>
    <div className="r2"><div className="cnt">{em("📦")} <b>{category.count}</b> products</div><button className="ib" onClick={() => openModal(<ProductPicker base={base} categoryId={category.id} />)}>Choose products</button>
      <button className="ib g" disabled={busy !== null} onClick={() => void act("save", () => call("POST", `${base}/ctl/categories/${category.id}`, { body: { name: name.trim(), emoji_id: emoji.trim() } }), "Saved")}><Busy on={busy === "save"}>Save</Busy></button>
      <button className="ib r" disabled={busy !== null} onClick={() => { if (window.confirm("Delete this category? Its products are not deleted.")) void act("del", () => call("DELETE", `${base}/ctl/categories/${category.id}`), "Deleted"); }}><Ic n="trash" /> Delete</button></div></div>;
}
function CategoriesForm({ base, d }: { base: string; d: Categories }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [add, setAdd] = useState({ emoji: "", name: "" });
  const [other, setOther] = useState({ emoji: showEmoji(d.other.emoji_id), name: d.other.name });
  const used = new Set(d.categories.flatMap((c) => c.pids));
  const others = d.products.filter((p) => !used.has(p.pid)).map((p) => p.name);
  // Like every other switch: it flips at once on screen and is sent with Save changes.
  const mode = useSwitches((changes) => sendTogether(changes.map(([, on]) => () => call("POST", `${base}/ctl/categories/mode`, { body: { on } }))));
  const modeOn = mode.bind("mode", d.mode).on;
  return <>
    <div className="cmode"><div className="t"><b>{em("🗂 Category mode")}</b><span>{modeOn ? "ON - customers pick a category first, then see its products." : "OFF - customers see all products in one list."}</span></div>
      <Toggle label="Category mode" {...mode.bind("mode", d.mode)} /></div>
    <SaveSwitches switches={mode} />
    {d.mode ? <>
      <div className="cstats"><span>📂 Categories <b>{d.categories.length}/{d.max}</b></span><span>{em("📦")} Products <b>{d.products.length}</b></span><span>🗃 In "{d.other.name}" <b>{others.length}</b></span></div>
      <div className="sec">Your categories</div>
      {d.categories.length ? d.categories.map((c) => <CategoryBox key={c.id} base={base} category={c} />) : <div className="note" style={{ margin: "0 4px 10px" }}>No categories yet. Add your first one below.</div>}
      <div className="sec">Add new category</div>
      <div className="cbox"><div className="r1"><input className="tx em" data-f="emoji" placeholder="Emoji" aria-label="New category emoji" value={add.emoji} autoComplete="off" onChange={(e) => setAdd({ ...add, emoji: e.target.value })} /><EmojiPickButton base={base} onPick={(e) => setAdd((a) => ({ ...a, emoji: e.id }))} />
        <input className="tx" data-f="name" placeholder="Category name" aria-label="New category name" maxLength={30} value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} /></div>
        <div className="chint" style={{ margin: "6px 2px 0" }}>Emoji is optional: tap the star to pick one of your saved premium emojis, or type a normal emoji.</div>
        <button className="btn" style={{ margin: "10px 0 0", height: 42 }} disabled={busy !== null} onClick={async () => {
          if (!add.name.trim()) return toast("Write a category name", "bad");
          if (await act("add", () => call("POST", `${base}/ctl/categories`, { body: { name: add.name.trim(), emoji_id: add.emoji.trim() } }), "Category added")) setAdd({ emoji: "", name: "" });
        }}><Busy on={busy === "add"} text="Adding">{em("＋")} Add category</Busy></button></div>
      <div className="sec">Default group</div>
      <div className="cbox"><div className="note" style={{ margin: "0 0 8px" }}>Products in no category appear here:</div>
        <div className="note" style={{ margin: "0 0 10px", color: "var(--txt)" }}>{others.length} product{others.length === 1 ? "" : "s"}: {others.length ? others.join(", ") : "none"}</div>
        <div className="r1"><input className="tx em" data-f="emoji" placeholder="Emoji" aria-label="Default group emoji" value={other.emoji} autoComplete="off" onChange={(e) => setOther({ ...other, emoji: e.target.value })} /><EmojiPickButton base={base} onPick={(e) => setOther((o) => ({ ...o, emoji: e.id }))} />
          <input className="tx" data-f="name" value={other.name} maxLength={30} placeholder="Group name" aria-label="Default group name" onChange={(e) => setOther({ ...other, name: e.target.value })} /></div>
        <div className="r2" style={{ justifyContent: "flex-end" }}><button className="ib g" style={{ padding: "0 18px" }} disabled={busy !== null} onClick={() => void act("other", () => call("POST", `${base}/ctl/categories/other`, { body: { name: other.name.trim(), emoji_id: other.emoji.trim() } }), "Saved")}><Busy on={busy === "other"}>Save</Busy></button></div></div>
    </> : <div className="chint" style={{ marginTop: 12 }}>Turn category mode ON to group your products into categories. A product can be in more than one category.</div>}
  </>;
}
export function CategoriesTab({ base }: { base: string }) {
  const q = useAdminQuery<Categories>(`${base}/ctl/categories`);
  if (!q.data) return q.error ? <LoadError error={q.error} /> : <Loading />;
  return <CategoriesForm base={base} d={q.data} />;
}

/* ---------------- Users ---------------- */
function BalanceBox({ base, user }: { base: string; user: BotUser }) {
  const { call, closeModal, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [mode, setMode] = useState<1 | -1>(1);
  const [amount, setAmount] = useState("");
  return <>
    <h3><Ic n="wallet" /> Balance - {user.name || user.username || user.user_id}</h3><div className="note">Wallet: <b>{rupee(user.wallet_inr)}</b></div>
    <div className="row" style={{ margin: "10px 0" }}><button className={mode > 0 ? "ib g" : "ib"} style={{ height: 40 }} onClick={() => setMode(1)}>{em("＋")} Add</button><button className={mode < 0 ? "ib r" : "ib"} style={{ height: 40 }} onClick={() => setMode(-1)}>− Deduct</button></div>
    <input className="tx" {...numInput} placeholder="Amount (₹)" aria-label="Amount (₹)" value={amount} onChange={(e) => setAmount(e.target.value)} />
    <div className="row" style={{ marginTop: 12 }}><button className="btn ghost" style={{ margin: 0 }} onClick={closeModal}>Cancel</button><button className="btn" style={{ margin: 0 }} disabled={busy !== null} onClick={async () => {
      const value = Number.parseFloat(amount); if (!(value > 0)) return toast("Enter an amount", "bad");
      if (await act("ok", () => call("POST", `${base}/ctl/users/${user.user_id}/balance`, { body: { amount_inr: mode * value } }), "Balance updated")) closeModal();
    }}><Busy on={busy === "ok"}>Save</Busy></button></div>
  </>;
}
function PricesBox({ base, user }: { base: string; user: BotUser }) {
  const { call, closeModal } = useAdmin();
  const { act, busy } = useShopAction();
  const products = useAdminQuery<Products>(`${base}/ctl/products`);
  const prices = useAdminQuery<{ prices: { plan_id: string; price: number }[] }>(`${base}/ctl/users/${user.user_id}/prices`);
  const [typed, setTyped] = useState<Record<string, string>>({});
  if (!products.data || !prices.data) return <Loading />;
  const current = new Map(prices.data.prices.map((x) => [x.plan_id, x.price]));
  const rows = products.data.products.flatMap((p) => p.plans.map((x) => ({ id: x.id, product: p.name, duration: x.duration, base: x.price })));
  const shown = (id: string) => typed[id] ?? (current.has(id) ? priceText(current.get(id)) : "");
  return <>
    <h3><Ic n="tag" /> Prices - {user.name || user.username || user.user_id}</h3><div className="note">Custom price for this user only (₹). Empty = normal bot price.</div>
    <div style={{ maxHeight: "52vh", overflowY: "auto", margin: "10px 0" }}>{rows.map((r) => <div className="sw" key={r.id}><div style={{ minWidth: 0 }}><b style={{ fontSize: 13 }}>{r.product}</b><div className="note">{r.duration} · normal {r.base ? rupee(r.base) : "hidden"}</div></div>
      <input className="tx" {...numInput} style={{ width: 92, height: 38 }} aria-label={`${r.product} ${r.duration} price`} value={shown(r.id)} onChange={(e) => setTyped({ ...typed, [r.id]: e.target.value })} /></div>)}</div>
    <div className="row"><button className="btn ghost" style={{ margin: 0 }} onClick={closeModal}>Close</button><button className="btn" style={{ margin: 0 }} disabled={busy !== null} onClick={async () => {
      const ok = await act("ok", async () => {
        for (const r of rows) {
          const value = shown(r.id).trim(), had = current.get(r.id);
          if (value === "" && had !== undefined) await call("DELETE", `${base}/ctl/users/${user.user_id}/prices/${r.id}`);
          else if (value !== "" && (had === undefined || Math.abs(Number.parseFloat(value) - had) > 0.001)) await call("POST", `${base}/ctl/users/${user.user_id}/prices`, { body: { plan_id: r.id, price: Number.parseFloat(value) } });
        }
      }, "Prices saved");
      if (ok) closeModal();
    }}><Busy on={busy === "ok"} text="Saving">Save all</Busy></button></div>
  </>;
}
// The kinds and orders the server's Users list understands (USER_FILTERS / USER_SORTS in server/src/routes/bot-shop.js); change both together.
const USER_KINDS = [["all", "All"], ["reseller", "Resellers"], ["banned", "Banned"], ["balance", "With balance"], ["empty", "No balance"], ["phone", "With phone"], ["buyers", "Buyers"]] as const;
const USER_ORDERS = [["newest", "Newest first"], ["oldest", "Oldest first"], ["high", "Highest balance"], ["low", "Lowest balance"]] as const;
type UserKind = (typeof USER_KINDS)[number][0];
export function UsersTab({ base }: { base: string }) {
  const { call, openModal } = useAdmin();
  const { act, busy } = useShopAction();
  const [typed, setTyped] = useState({ q: "", min: "", max: "" });
  const [search, setSearch] = useState({ q: "", min: "", max: "" });
  const [filter, setFilter] = useState<UserKind>("all");
  const [sort, setSort] = useState<(typeof USER_ORDERS)[number][0]>("newest");
  // The customer whose page is open; the list keeps its search and filters underneath.
  const [viewing, setViewing] = useState<string | null>(null);
  const q = useAdminQuery<{ users: BotUser[]; filters?: boolean; details?: boolean; total?: number }>(`${base}/ctl/users`, { q: search.q, filter, sort, min: search.min, max: search.max });
  // An older server knows only the first three kinds and no balance range or order: the extra controls stay hidden until it says it does.
  const [full, setFull] = useState(false);
  useEffect(() => { if (q.data?.filters) setFull(true); }, [q.data?.filters]);
  const apply = () => setSearch({ q: typed.q.trim(), min: typed.min.trim(), max: typed.max.trim() });
  const onEnter = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") apply(); };
  const clear = () => { const none = { q: "", min: "", max: "" }; setTyped(none); setSearch(none); setFilter("all"); setSort("newest"); };
  const narrowed = search.q !== "" || search.min !== "" || search.max !== "" || filter !== "all" || sort !== "newest";
  const flags = (u: BotUser, body: Record<string, boolean>) => void act(`${u.user_id}`, () => call("POST", `${base}/ctl/users/${u.user_id}/flags`, { body }), "Saved");
  if (viewing) return <UserDetailsPage base={base} userId={viewing} onBack={() => setViewing(null)} />;
  return <>
    <div className="row" style={{ marginBottom: 8 }}><input className="tx" placeholder="Search id / username / name / phone" aria-label="Search id / username / name / phone" value={typed.q} onChange={(e) => setTyped({ ...typed, q: e.target.value })} onKeyDown={onEnter} />
      <button className="ib" style={{ flex: "none", height: 44 }} aria-label="Search" onClick={apply}><Ei of="🔍" plain /></button></div>
    {full ? <div className="row" style={{ marginBottom: 8 }}>
      <input className="tx" inputMode="decimal" placeholder="Min balance ₹" aria-label="Minimum balance in rupees" value={typed.min} onChange={(e) => setTyped({ ...typed, min: e.target.value.replace(/[^0-9.]/g, "") })} onKeyDown={onEnter} />
      <input className="tx" inputMode="decimal" placeholder="Max balance ₹" aria-label="Maximum balance in rupees" value={typed.max} onChange={(e) => setTyped({ ...typed, max: e.target.value.replace(/[^0-9.]/g, "") })} onKeyDown={onEnter} />
      <button className="ib g" style={{ flex: "none", height: 44 }} onClick={apply}>Apply</button></div> : null}
    <div className="row" style={{ marginBottom: 10, flexWrap: "wrap" }}>{USER_KINDS.slice(0, full ? USER_KINDS.length : 3).map(([id, label]) => <button key={id} className={filter === id ? "chip on" : "chip"} style={{ flex: "1 1 30%" }} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}</div>
    {full ? <div className="row" style={{ marginBottom: 10, alignItems: "center" }}>
      <select className="sel" aria-label="Order of the list" value={sort} onChange={(e) => { const next = USER_ORDERS.find(([id]) => id === e.target.value); if (next) setSort(next[0]); }}>{USER_ORDERS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
      {narrowed ? <button className="ib" style={{ flex: "none", height: 44 }} onClick={clear}>Clear</button> : null}</div> : null}
    {full && q.data ? <div className="st" style={{ marginBottom: 8 }}><span>{q.data.total ?? 0} {q.data.total === 1 ? "user" : "users"} found{(q.data.total ?? 0) > q.data.users.length ? `, showing the first ${q.data.users.length}` : ""}</span></div> : null}
    <div>{!q.data ? (q.error ? <LoadError error={q.error} /> : null) : q.data.users.length ? q.data.users.map((u) => <div className="sub" key={u.user_id}>
      <div className="h">{em("👤")} {u.name || u.username || u.user_id} {u.is_reseller ? <span className="tag p">Reseller</span> : null}{u.is_banned ? <span className="tag r">Banned</span> : null}</div>
      <div className="st"><span><Ei of="🆔" /> {u.user_id}</span><span><Ei of="👛" /> {rupee(u.wallet_inr)}</span>{u.username ? <span>@{u.username}</span> : null}{u.phone ? <span><Ei of="📞" /> {u.phone}</span> : null}</div>
      <div className="acts">{q.data?.details ? <button className="ib" style={{ flex: "1 1 100%" }} onClick={() => setViewing(u.user_id)}>{em("📋")} View all details</button> : null}<button className="ib g" onClick={() => openModal(<BalanceBox base={base} user={u} />)}>{em("💲")} Balance</button><button className="ib" onClick={() => openModal(<PricesBox base={base} user={u} />)}>{em("🏷")} Prices</button>
        <button className="ib" disabled={busy !== null} onClick={() => flags(u, { is_reseller: !u.is_reseller })}>{u.is_reseller ? "Remove reseller" : "Make reseller"}</button>
        <button className={u.is_banned ? "ib g" : "ib r"} disabled={busy !== null} onClick={() => flags(u, { is_banned: !u.is_banned })}>{u.is_banned ? "Unban" : "Ban"}</button></div></div>)
      : <EmptyBox title="No users" />}</div>
  </>;
}

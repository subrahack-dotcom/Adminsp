import { Ic } from "@/components/icon";
import { useEffect, useRef, useState } from "react";
import { useAdmin, useAdminQuery } from "@/components/admin/core";
import { CategoriesTab, ProductsTab, UsersTab } from "./bot-catalog";
import { AlertsTab } from "./bot-alerts";
import { DesignTab } from "./bot-design";
import { useBotEmojis } from "./bot-emojis";
import { AddPremiumEmoji, PremiumNote, TokenText, insertAtCursor } from "./emoji-tokens";
import { emojiToken, textParts } from "@/lib/bot-design";
import { FormatBar, RichView } from "./rich-text";
import { NotifyTab } from "./bot-notify";
import { OwnersCard } from "./bot-owners";
import { ButtonsEditor, ButtonsPreview } from "./message-buttons";
import { buttonsProblem, tidyButtons, type NotifyButton } from "@/lib/purchase-notify";
import { em, Ei } from "./emoji";
import { REMOVE_SHOP_KEY_FIRST, apiKeyBoxes, keyStatus } from "@/lib/bot-load-source";
import { paymentGateway, paymentKeys } from "@/lib/bot-payment";
import { Busy, LoadError, Loading, rupee, useShopAction } from "./shared";

type Info = { id: string; shop_name: string; bot_username: string; admin_tg_id: string; running: boolean; notify_allowed?: boolean; alerts_allowed?: boolean };
type Dashboard = {
  /** Profit = what customers paid - what the bot owner paid the shop; from a server of 2026-12-26.profit-1 or newer. */
  profit_inr?: number; profit_today_inr?: number; profit_month_inr?: number;
  revenue_inr: number; revenue_today_inr: number; orders_today: number; revenue_month_inr: number; orders_month: number; orders: number;
  users: number; resellers: number; banned: number; wallet_inr: number; plans_live: number; plans_total: number;
  top: { item: string; orders: number; revenue_inr: number }[];
  recent: { item: string; user_id: string; date: string; price_inr: number; order_no?: number | null }[];
};
type Settings = { settings: Record<string, string>; famgateway?: boolean; api_auto: boolean; direct_allowed: boolean; direct_on: boolean; api_payer?: string; api_problem?: string };
type BroadcastState = { state: "idle" | "running" | "done"; total: number; sent: number; failed: number; blocked: number; max_buttons?: number; button_colors?: string[]; can_test?: boolean; /** true when the server shows {e<n>} in the message as that saved premium emoji; missing on an older server */ emoji_tokens?: boolean; /** true when the server sends the text styles (bold, monospace, a quote …) a message carries; missing on an older server */ text_styles?: boolean };
type TabId = "dash" | "prod" | "cat" | "users" | "pay" | "dsg" | "bc" | "ntf" | "alr" | "ctl";
const TABS: [TabId, string][] = [["dash", "Sales"], ["prod", "Products"], ["cat", "Categories"], ["users", "Users"], ["pay", "Payment"], ["dsg", "Design"], ["bc", "Broadcast"], ["ntf", "Notify"], ["alr", "Alerts"], ["ctl", "Control"]];
/** The Notify tab exists only on bots the admin opened purchase notifications for, the Alerts tab only on bots the admin opened admin alerts for. */
export const botTabs = (notifyAllowed: boolean, alertsAllowed = false) => TABS.filter(([id]) => (id !== "ntf" || notifyAllowed) && (id !== "alr" || alertsAllowed));

const st = (label: string, value: string | number, cls = "stc") => <div className={cls}><div className="note">{em(label)}</div><b>{value}</b></div>;
function SalesTab({ base }: { base: string }) {
  const q = useAdminQuery<Dashboard>(`${base}/ctl/dashboard`);
  const d = q.data;
  if (!d) return q.error ? <LoadError error={q.error} /> : <Loading />;
  return <>
    {d.profit_inr === undefined ? null : <><div className="sec">Profit</div><div className="grid2" data-testid="bot-profit">
      {st("💵 Total profit", rupee(d.profit_inr), "stc hl")}{st("📅 Profit today", rupee(d.profit_today_inr ?? 0))}{st("🗓 Profit this month", rupee(d.profit_month_inr ?? 0), "stc wide")}</div>
      <div className="note">Profit = what your customers paid − what you paid the shop for those keys. Keys you uploaded yourself cost nothing.</div></>}
    <div className="sec">Sales</div><div className="grid2">
      {st("💰 Total revenue", rupee(d.revenue_inr), "stc hl")}{st("📅 Revenue today", rupee(d.revenue_today_inr))}{st("🛒 Orders today", d.orders_today)}
      {st("🗓 Revenue this month", rupee(d.revenue_month_inr))}{st("🗓 Orders this month", d.orders_month)}{st("🛒 Total orders", d.orders, "stc wide")}</div>
    <div className="sec">Customers</div><div className="grid2">{st("👥 Users", d.users)}{st("👑 Resellers", d.resellers)}{st("🚫 Banned", d.banned)}{st("👛 Users wallet", rupee(d.wallet_inr))}</div>
    <div className="sec">Catalog</div><div className="grid2">{st("📦 Plans (live / total)", `${d.plans_live} / ${d.plans_total}`)}</div>
    <div className="card"><h3><Ic n="trophy" /> Best sellers</h3>{d.top.length ? d.top.map((t) => <div className="sw" key={t.item}><div style={{ minWidth: 0 }}><b style={{ fontSize: 13 }}>{t.item}</b></div><span className="note">{t.orders} sold · {rupee(t.revenue_inr)}</span></div>) : <div className="note">No sales yet.</div>}</div>
    <div className="card"><h3><Ic n="clock" /> Recent orders</h3>{d.recent.length ? d.recent.map((o, i) => <div className="sw" key={i}><div style={{ minWidth: 0 }}><b style={{ fontSize: 13 }}>{o.order_no ? `#${o.order_no} · ` : ""}{o.item}</b><div className="note">user {o.user_id} · {o.date.slice(0, 16)}</div></div><b>{rupee(o.price_inr)}</b></div>) : <div className="note">No orders yet.</div>}</div>
    <div className="note">The bot buys keys from your website wallet, so keep it topped up.</div>
  </>;
}

// The third entry is a line under the name. A switch the server does not send (an older server) is not shown and not saved.
const SWITCHES: [string, string, string?][] = [["bot_maintenance", "Bot maintenance"], ["payment_maintenance", "Payment maintenance"], ["reseller_enabled", "Reseller system"],
  ["reseller_banner", "Reseller banner", "Sends a picture banner to a user when they become a reseller, get the role back, or lose it."], ["spin_enabled", "Lucky Spin"]];
const NEEDS: Record<"fampay" | "paytm", string> = { fampay: "fampay_api_key", paytm: "paytm_gateway_api_key" };
function PaymentForm({ base, data }: { base: string; data: Settings }) {
  const { call } = useAdmin();
  const { act, busy } = useShopAction();
  const [v, setV] = useState<Record<string, string>>(data.settings);
  const [prov, setProv] = useState<"fampay" | "paytm">(data.settings["payment_provider"] === "paytm" ? "paytm" : "fampay");
  const val = (k: string) => (v[k] ?? "").trim();
  const boxes = apiKeyBoxes(data);
  const gateway = paymentGateway(data);
  const inp = (k: string, label: string, placeholder: string, hint?: string) => <>
    <span className="lbl">{label}</span><input className="tx" aria-label={label} value={v[k] ?? ""} placeholder={placeholder} autoComplete="off" autoCapitalize="off" onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    {hint ? <div className="note" style={{ marginTop: 4 }}>{hint}</div> : null}
  </>;
  // Each card saves only its own fields.
  const save = (group: string, keys: string[], extra: Record<string, string> = {}) =>
    <button className="btn" style={{ marginTop: 12 }} disabled={busy !== null} onClick={() => void act(group, () => call("POST", `${base}/ctl/settings`, { body: { values: { ...extra, ...Object.fromEntries(keys.map((k) => [k, val(k)])) } } }), "Saved")}>
      <Busy on={busy === group}>{em(`💾 Save ${group}`)}</Busy></button>;
  async function activate(next: "fampay" | "paytm") {
    const was = prov; setProv(next);
    if (!(await act(`use-${next}`, () => call("POST", `${base}/ctl/settings`, { body: { values: { payment_provider: next } } }), `${next === "fampay" ? "FamPay" : "Paytm"} is now active`))) setProv(was);
  }
  // Owner's rule: the "Pay by link" button under a payment QR is the bot owner's own switch, off until they turn it on. UPI apps refuse a
  // link payment to a personal UPI ID, so only an owner whose gateway pays to a merchant UPI ID turns it on. An older server sends no such switch.
  const hasPayLink = "pay_link" in data.settings;
  const payLink = hasPayLink ? <div className="sw" style={{ marginTop: 12 }}><div style={{ minWidth: 0 }}><b>Pay by link button</b>
    <div className="note">Shows a Pay by link button under the payment QR in your bot. Turn it on only if your payment account has a merchant (business) UPI ID. With a personal UPI ID, UPI apps decline a payment opened from a link.</div></div>
    <button className={v["pay_link"] === "1" ? "tog on" : "tog"} role="switch" aria-checked={v["pay_link"] === "1"} aria-label="Pay by link button" onClick={() => setV({ ...v, pay_link: v["pay_link"] === "1" ? "0" : "1" })} /></div> : null;
  const payKeys = [...paymentKeys(gateway), ...(hasPayLink ? ["pay_link"] : [])];
  return <>
    {gateway === "famgateway" ? <div className="card"><h3><Ic n="card" /> Payment method</h3>
      <div className="note" style={{ marginBottom: 8 }}>Your users add balance through <b>FamGateway</b> (famgateway.in). The money goes to the FamGateway account connected to the API key you enter below.</div>
      <div className="sw" style={{ marginBottom: 6 }}><div style={{ minWidth: 0 }}><b>FamGateway</b><div className="note">{val("famgateway_api_key") ? "Details added" : em("⚠ Details missing - users cannot pay yet")}</div></div>
        <span className="tag g" style={{ flex: "none" }}>{em("Active")}</span></div>
      {inp("famgateway_api_key", "FamGateway API key", "Paste your FamGateway key")}
      {payLink}{save("payment", payKeys)}</div> : <div className="card"><h3><Ic n="card" /> Payment method</h3>
      <div className="note" style={{ marginBottom: 8 }}>Only the <b>Active</b> method is used when your users add balance. The money goes to the account connected to the API key you enter below. Each method (FamPay and Paytm) has its own key from your payment gateway.</div>
      {(["fampay", "paytm"] as const).map((k) => { const on = prov === k, ready = Boolean(val(NEEDS[k])); return <div className="sw" style={{ marginBottom: 6 }} key={k}>
        <div style={{ minWidth: 0 }}><b>{k === "fampay" ? "FamPay" : "Paytm"}</b><div className="note">{ready ? "Details added" : em(`⚠ Details missing${on ? " - users cannot pay yet" : ""}`)}</div></div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flex: "none" }}><span className={`tag ${on ? "g" : "r"}`}>{em(on ? "Active" : "Off")}</span>
          <button className="ib" style={{ height: 34, flex: "none", padding: "0 12px" }} disabled={on} onClick={() => void activate(k)}>{on ? "Selected" : "Activate"}</button></div></div>; })}
      <div className={prov === "fampay" ? "" : "hide"}>{inp("fampay_api_key", "FamPay API key", "Paste your FamPay key")}</div>
      <div className={prov === "paytm" ? "" : "hide"}>{inp("paytm_gateway_api_key", "Paytm API key", "Paste your Paytm key")}</div>
      {payLink}{save("payment", payKeys, { payment_provider: prov })}</div>}
    <div className="card"><h3><Ic n="store" /> Shop details</h3>{inp("store_display_name", "Shop name", "Your shop name")}{inp("support_username", "Support username", "@yourusername", "Shown to your users on the Support button.")}
      {inp("usdt_rate", "USDT rate (₹ per $)", "83")}{inp("reseller_upgrade_price", "Reseller upgrade price (₹)", "250", "A user pays this once from their bot wallet to unlock your reseller prices. Needs the Reseller system switch on.")}{save("shop details", ["store_display_name", "support_username", "usdt_rate", "reseller_upgrade_price"])}</div>
    <div className="card"><h3><Ic n="switch" /> Switches</h3>{SWITCHES.filter(([k]) => k in data.settings).map(([k, label, hint]) => <div className="sw" key={k}><div style={{ minWidth: 0 }}><b>{label}</b>{hint ? <div className="note">{hint}</div> : null}</div>
      <button className={v[k] === "1" ? "tog on" : "tog"} role="switch" aria-checked={v[k] === "1"} aria-label={label} onClick={() => setV({ ...v, [k]: v[k] === "1" ? "0" : "1" })} /></div>)}{save("switches", SWITCHES.map(([k]) => k).filter((k) => k in data.settings))}</div>
    <div className="card"><h3><Ic n="gift" /> Rewards</h3>
      {inp("referral_pct", "Referral commission (%)", "1", "What a user earns on each purchase made by people they invited, added to their bot wallet at once. Empty = 1%.")}
      {inp("top_buyer_prize", "Top buyer prize (₹)", "0", "Shown on Top Buyers as the prize for #1. You give this prize yourself after the month ends. Empty = no prize line.")}
      <div className="note" style={{ marginTop: 12 }}>Lucky Spin gives each user one free spin a day. It only works while the <b>Lucky Spin</b> switch above is on. A money prize is added to the user's wallet in your bot.</div>
      {inp("spin_balance_pct", "Chance to win money (%)", "20")}{inp("spin_balance_min", "Money prize from (₹)", "1")}{inp("spin_balance_max", "Money prize up to (₹)", "10")}
      {inp("spin_coupon_pct", "Chance to win a coupon (%)", "15")}{inp("spin_coupon_min", "Coupon from (% off)", "5")}{inp("spin_coupon_max", "Coupon up to (% off)", "15")}
      {save("rewards", ["referral_pct", "top_buyer_prize", "spin_balance_pct", "spin_balance_min", "spin_balance_max", "spin_coupon_pct", "spin_coupon_min", "spin_coupon_max"])}
      <div className="note" style={{ marginTop: 10 }}>How To Buy video: open your bot in Telegram from the admin account and send it the video. The bot asks before using it.</div></div>
    {boxes.shop ? <div className="card"><h3><Ic n="key" /> Shop Collection API key</h3>
      <div className="note" style={{ marginBottom: 6 }}>{data.api_auto ? "Not set yet." : em(data.direct_on ? "✅ Saved, but not used while the Real Admin Shop token below is set. Keep only one of the two." : keyStatus(data))} Paste your API key and save: every product then goes on sale in your bot at the shop's default price by itself, and you can change any price in Products. Without a key here, your bot shows no shop product.</div>
      {inp("store_api_key", "API key", "Paste your API key", "Empty and saved = no key set.")}{save("API key", ["store_api_key"])}</div> : null}
    {boxes.real === "hidden" ? null : <div className="card"><h3><Ic n="plug" /> Real Admin Shop API</h3>
      {boxes.real === "locked" ? <>
        <div className="note" style={{ marginBottom: 6 }}>{em("🔒")} {REMOVE_SHOP_KEY_FIRST} Only one of the two can be used at a time.</div>
        <span className="lbl">Real Admin Shop API token</span><input className="tx" aria-label="Real Admin Shop API token" value="" placeholder="Remove the Shop Collection API key first" disabled readOnly />
        <button className="btn" style={{ marginTop: 12 }} disabled>{em("💾 Save real API")}</button>
      </> : <>
        <div className="note" style={{ marginBottom: 6 }}>{data.direct_on ? em("✅ Connected. Your bot sells the Real Admin Shop's products and this shop's own stock.") : "Not connected yet."} Paste your Real Admin Shop API token, save, then press <b>Load products from shop</b> in Products. Products come at the Real Admin Shop's own price, and every order for them is charged to that token's account there, not to your wallet here. Own-stock products still use your wallet here.</div>
        {inp("real_api_key", "Real Admin Shop API token", "Paste the token", "Empty and saved = no Real Admin Shop token set.")}{save("real API", ["real_api_key"])}
      </>}</div>}
  </>;
}
export function PaymentTab({ base }: { base: string }) {
  const q = useAdminQuery<Settings>(`${base}/ctl/settings`);
  if (!q.data) return q.error ? <LoadError error={q.error} /> : <Loading />;
  return <PaymentForm base={base} data={q.data} />;
}

export function BroadcastTab({ base }: { base: string }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const dash = useAdminQuery<Dashboard>(`${base}/ctl/dashboard`);
  const status = useAdminQuery<BroadcastState>(`${base}/broadcast`);
  const [text, setText] = useState("");
  const [buttons, setButtons] = useState<NotifyButton[]>([]);
  const x = status.data;
  // {e<n>} in the message is a saved premium emoji; only a server that says so understands it. The pictures are read once one is named.
  const tokens = x?.emoji_tokens === true;
  // The style buttons and the styled preview: only for a server that sends the styles, so an older one never posts raw tags.
  const styles = x?.text_styles === true;
  const box = useRef<HTMLTextAreaElement>(null);
  const premium = useBotEmojis(base, tokens && /\{e\d{1,6}\}/.test(text));
  const running = x?.state === "running";
  const refetch = status.refetch;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refetch(), 2000);
    return () => clearInterval(timer);
  }, [running, refetch]);
  if (!dash.data) return dash.error ? <LoadError error={dash.error} /> : <Loading />;
  const users = dash.data.users, done = x ? x.sent + x.failed + x.blocked : 0;
  // Buttons need the new server; an older one does not say how many it takes, so the editor stays hidden there.
  const maxButtons = x?.max_buttons ?? 0;
  /** The message as it will be sent, or nothing (after saying why) when it is not ready. */
  const ready = () => {
    const message = text.trim(); if (!message) { toast("Write a message first", "bad"); return null; }
    const problem = buttonsProblem(buttons, maxButtons || 2); if (problem) { toast(problem, "bad"); return null; }
    return buttons.length ? { text: message, buttons: tidyButtons(buttons) } : { text: message };
  };
  return <><div className="card"><h3><Ic n="megaphone" /> Broadcast</h3>
    <div className="note" style={{ marginBottom: 8 }}>Your message goes to all <b>{users}</b> users of your bot, as a normal message from your bot.</div>
    <textarea ref={box} className="tx" maxLength={3500} placeholder="Write your message…" aria-label="Broadcast message" style={{ minHeight: 150 }} value={text} onChange={(e) => setText(e.target.value)} />
    <div className="note" style={{ textAlign: "right", margin: "4px 0 8px" }}>{text.length} / 3500</div>
    {styles ? <div style={{ marginBottom: 10 }}><FormatBar box={box} text={text} max={3500} onChange={setText} /></div> : null}
    {styles && !tokens && text.trim() ? <div style={{ marginBottom: 10 }}><span className="lbl">Preview</span>
      <div className="card" style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }} data-testid="broadcast-preview"><RichView parts={textParts(text.trim())} emojis={[]} /></div></div> : null}
    {tokens ? <div style={{ marginBottom: 10 }}><AddPremiumEmoji base={base} disabled={busy !== null} onPick={(e) => {
      const next = insertAtCursor(box, text, emojiToken(e.n));
      if (next.length > 3500) return toast("This message can have at most 3500 characters", "bad");
      setText(next);
    }} /><PremiumNote />
      {text.trim() ? <><span className="lbl" style={{ marginTop: 10 }}>Preview</span>
        <div className="card" style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }} data-testid="broadcast-preview">{styles ? <RichView parts={textParts(text.trim())} emojis={premium.emojis} loaded={Boolean(premium.data)} /> : <TokenText text={text.trim()} emojis={premium.emojis} loaded={Boolean(premium.data)} />}</div></> : null}</div> : null}
    <ButtonsPreview buttons={buttons} testId="broadcast-buttons-preview" style={{ marginBottom: 10 }} />
    {x?.can_test ? <><button className="ib" style={{ height: 38, padding: "0 12px", marginBottom: 6 }} disabled={busy !== null} onClick={() => {
      const body = ready(); if (body) void act("test", () => call("POST", `${base}/broadcast/test`, { body }), "Test sent to your bot admin Telegram");
    }}><Busy on={busy === "test"} text="Sending">{em("🧪")} Send a test to me only</Busy></button>
    <div className="note" style={{ marginBottom: 10 }}>The test goes only to the bot admin's Telegram. No user gets it.</div></> : null}
    <button className="btn" disabled={busy !== null || running} onClick={async () => {
      const body = ready(); if (!body) return;
      if (!window.confirm(`Send this message to ${users} users now?`)) return;
      if (await act("go", () => call("POST", `${base}/broadcast`, { body }), "Broadcast started")) { setText(""); setButtons([]); }
    }}><Busy on={busy === "go"} text="Sending">{em("📣")} Send to all users</Busy></button>
    <div style={{ marginTop: 12 }}>{x && x.state !== "idle" ? <div className="card" style={{ margin: 0 }}><b>{em(running ? "⏳ Sending…" : "✅ Finished")}</b>
      <div style={{ height: 8, borderRadius: 6, background: "var(--line)", margin: "8px 0", overflow: "hidden" }}><div style={{ height: "100%", width: `${x.total ? Math.round((done * 100) / x.total) : 0}%`, background: "var(--ok)" }} /></div>
      <div className="note">{em(`✅ delivered ${x.sent} · 🚫 blocked the bot ${x.blocked} · ⚠ failed ${x.failed} · total ${x.total}`)}</div></div> : null}</div>
  </div>
  {maxButtons ? <ButtonsEditor buttons={buttons} max={maxButtons} colors={x?.button_colors ?? []} onChange={setButtons} /> : null}</>;
}

function ControlTab({ base }: { base: string }) {
  const { call } = useAdmin();
  const { act, busy } = useShopAction();
  return <><div className="card"><h3><Ic n="power" /> Bot control</h3>
    <div className="note" style={{ marginBottom: 10 }}>New products and durations reach your bot automatically every 2 minutes. Restart if your bot ever stops answering.</div>
    <div className="ctlg"><button className="ib" disabled={busy !== null} onClick={() => void act("restart", () => call("POST", `${base}/control`, { body: { action: "restart" } }), "Done")}><Busy on={busy === "restart"}>{em("♻ Restart")}</Busy></button></div></div>
    <OwnersCard base={base} /></>;
}

/** Manage My Shop: everything the owner of one hosted bot controls from the website. */
export function BotPanel({ botId, onBack }: { botId: string; onBack: () => void }) {
  const base = `/hosting/bots/${botId}`;
  const info = useAdminQuery<Info>(`${base}/info`);
  const [tab, setTab] = useState<TabId>("dash");
  const tabs = useRef<HTMLDivElement>(null);
  const back = <button className="back" onClick={onBack}>‹ Bot Hosting</button>;
  if (!info.data) return <>{back}{info.error ? <LoadError error={info.error} /> : <Loading />}</>;
  const pick = (id: TabId, chip: HTMLButtonElement) => {
    setTab(id);
    const bar = tabs.current;
    if (bar) bar.scrollTo({ left: chip.offsetLeft - (bar.clientWidth - chip.offsetWidth) / 2, behavior: "smooth" });
  };
  return <>
    {back}
    <div className="bh"><div className="bh-av"><Ei of="🤖" /></div><div className="bh-m"><b>{info.data.shop_name || "Bot"}</b><span>@{info.data.bot_username || "-"}</span></div>
      <span className={`tag ${info.data.running ? "g" : "r"}`}>{info.data.running ? "Running" : "Offline"}</span></div>
    <div className="bh-meta"><span><Ei of="🛡" /> Bot admin <b>{info.data.admin_tg_id}</b></span></div>
    <div className="bt-tabs" ref={tabs}>{botTabs(Boolean(info.data.notify_allowed), Boolean(info.data.alerts_allowed)).map(([id, label]) => <button key={id} className={id === tab ? "chip on" : "chip"} onClick={(e) => pick(id, e.currentTarget)}>{em(label)}</button>)}</div>
    <div>
      {tab === "dash" ? <SalesTab base={base} /> : null}
      {tab === "prod" ? <ProductsTab base={base} /> : null}
      {tab === "cat" ? <CategoriesTab base={base} /> : null}
      {tab === "users" ? <UsersTab base={base} /> : null}
      {tab === "pay" ? <PaymentTab base={base} /> : null}
      {tab === "dsg" ? <DesignTab base={base} /> : null}
      {tab === "bc" ? <BroadcastTab base={base} /> : null}
      {tab === "ntf" && info.data.notify_allowed ? <NotifyTab base={base} shop={info.data.shop_name} /> : null}
      {tab === "alr" && info.data.alerts_allowed ? <AlertsTab base={base} /> : null}
      {tab === "ctl" ? <ControlTab base={base} /> : null}
    </div>
  </>;
}

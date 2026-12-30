import { Ic } from "@/components/icon";
import { useRef, useState } from "react";
import { useAdmin, useAdminQuery } from "@/components/admin/core";
import { FIELD_HELP, notifyPreview, notifyProblem, tidyButtons, type NotifyConfig } from "@/lib/purchase-notify";
import { lastSaleLine, type LastSale, type RecentSend } from "@/lib/admin-alerts";
import { RecentSends } from "./bot-alerts";
import { emojiToken } from "@/lib/bot-design";
import { useBotEmojis } from "./bot-emojis";
import { AddPremiumEmoji, PremiumNote, TokenText, insertAtCursor } from "./emoji-tokens";
import { ButtonsEditor, ButtonsPreview } from "./message-buttons";
import { em } from "./emoji";
import { Busy, LoadError, Loading, useShopAction } from "./shared";

type NotifyData = NotifyConfig & { allowed: boolean; fields: string[]; max_buttons: number; button_colors?: string[]; default_text: string; can_test_me?: boolean; /** true when the server shows {e<n>} in the message as that saved premium emoji; missing on an older server */ emoji_tokens?: boolean; recent?: RecentSend[]; last_sale?: LastSale | null };

function Switch({ label, note, on, onChange }: { label: string; note: string; on: boolean; onChange: (next: boolean) => void }) {
  return <div className="sw"><div style={{ minWidth: 0 }}><b>{label}</b><div className="note">{note}</div></div>
    <button className={on ? "tog on" : "tog"} role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} /></div>;
}

function NotifyForm({ base, data, shop }: { base: string; data: NotifyData; shop: string }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [c, setC] = useState<NotifyConfig>({ broadcast_on: data.broadcast_on, group_on: data.group_on, text: data.text, group_chat: data.group_chat, group_topic: data.group_topic, buttons: data.buttons });
  const [saved, setSaved] = useState(true);
  const set = (patch: Partial<NotifyConfig>) => { setC({ ...c, ...patch }); setSaved(false); };
  const body = (): NotifyConfig => ({ ...c, text: c.text.trim(), group_chat: c.group_chat.trim(), group_topic: c.group_topic.trim(), buttons: tidyButtons(c.buttons) });
  async function save() {
    const problem = notifyProblem(c, data.max_buttons);
    if (problem) return toast(problem, "bad");
    if (await act("save", () => call("POST", `${base}/ctl/notify`, { body: body() }), "Purchase notifications saved")) setSaved(true);
  }
  const [warning, setWarning] = useState("");
  // {e<n>} in the message is a saved premium emoji; only a server that says so understands it. The pictures are read once one is named.
  const tokens = data.emoji_tokens === true;
  const box = useRef<HTMLTextAreaElement>(null);
  const premium = useBotEmojis(base, tokens && /\{e\d{1,6}\}/.test(c.text));
  function addEmoji(n: number) {
    const next = insertAtCursor(box, c.text, emojiToken(n));
    if (next.length > 1000) return toast("This message can have at most 1000 characters", "bad");
    set({ text: next });
  }
  // A test goes out even while its switch is off; the server then says that real purchases are not announced.
  async function test(key: string, path: string, done: string) {
    let said = "";
    const ok = await act(key, async () => { said = (await call<{ warning?: string } | null>("POST", `${base}${path}`))?.warning ?? ""; });
    if (!ok) return;
    setWarning(said);
    toast(said || done, said ? "bad" : "ok");
  }
  return <>
    <div className="card"><h3><Ic n="chat" /> Purchase message</h3>
      <div className="note" style={{ marginBottom: 8 }}>Sent each time a customer gets a key in your bot. A waiting, failed or refunded order is never announced, and the full key is never shown: only its last 3 characters can appear.</div>
      <textarea ref={box} className="tx" maxLength={1000} aria-label="Purchase message" style={{ minHeight: 140, paddingTop: 10 }} value={c.text} onChange={(e) => set({ text: e.target.value })} />
      <div className="note" style={{ textAlign: "right", margin: "4px 0 8px" }}>{c.text.length} / 1000</div>
      <div className="note" style={{ marginBottom: 6 }}>Tap a word to add it. It is replaced with the real value in every message:</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{data.fields.map((f) => <button key={f} className="chip" style={{ textTransform: "none" }} title={FIELD_HELP[f] ?? f} onClick={() => set({ text: `${c.text}{${f}}`.slice(0, 1000) })}>{`{${f}}`}</button>)}</div>
      <div className="note" style={{ marginTop: 6 }}>{data.fields.map((f) => `{${f}} = ${FIELD_HELP[f] ?? f}`).join(" · ")}</div>
      <button className="ib" style={{ marginTop: 10, height: 34, padding: "0 12px" }} onClick={() => set({ text: data.default_text })}>Use the starter message</button>
      {tokens ? <div style={{ marginTop: 10 }}><AddPremiumEmoji base={base} disabled={busy !== null} onPick={(e) => addEmoji(e.n)} /><PremiumNote /></div> : null}
      <span className="lbl" style={{ marginTop: 12 }}>Preview</span>
      <div className="card" style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }} data-testid="notify-preview">{tokens && c.text ? <TokenText text={notifyPreview(c.text, shop)} emojis={premium.emojis} loaded={Boolean(premium.data)} /> : notifyPreview(c.text, shop) || "…"}
        <ButtonsPreview buttons={c.buttons} style={{ marginTop: 10 }} /></div>
    </div>
    <ButtonsEditor buttons={c.buttons} max={data.max_buttons} colors={data.button_colors ?? []} onChange={(buttons) => set({ buttons })} />
    <div className="card"><h3><Ic n="send" /> Where it is sent</h3>
      <Switch label="Broadcast to all bot users" note="Every user of your bot gets the message, except the buyer." on={c.broadcast_on} onChange={(on) => set({ broadcast_on: on })} />
      <Switch label="Send to a group or topic" note="One message in your Telegram group, or in one topic of it." on={c.group_on} onChange={(on) => set({ group_on: on })} />
      {data.can_test_me ? <><button className="ib" style={{ marginTop: 10, height: 38, padding: "0 12px" }} disabled={busy !== null || !saved || !c.text.trim()} onClick={() => void test("testme", "/ctl/notify/test-me", "Test message sent to your bot admin Telegram")}>
        <Busy on={busy === "testme"} text="Sending">Send a test message to me only</Busy></button>
      <div className="note" style={{ marginTop: 6 }}>Shows how the broadcast looks. It goes only to the bot admin's Telegram, no user gets it.</div></> : null}
      <span className="lbl" style={{ marginTop: 10 }}>Group ID</span><input className="tx" aria-label="Group ID" autoCapitalize="off" autoComplete="off" maxLength={64} placeholder="-1001234567890" value={c.group_chat} onChange={(e) => set({ group_chat: e.target.value })} />
      <span className="lbl">Topic ID (only for a group with topics)</span><input className="tx" aria-label="Topic ID" inputMode="numeric" maxLength={10} placeholder="Leave empty for the whole group" value={c.group_topic} onChange={(e) => set({ group_topic: e.target.value })} />
      <div className="note" style={{ marginTop: 8 }}>How to find them: add your bot to the group, then send <b>/id</b> in the group (inside the topic, if you use one) from your bot admin account. The bot replies with the Group ID and Topic ID. The bot must be allowed to send messages there.</div>
      <button className="ib" style={{ marginTop: 10, height: 38, padding: "0 12px" }} disabled={busy !== null || !saved || !c.group_chat.trim()} onClick={() => void test("test", "/ctl/notify/test", "Test message sent to the group")}>
        <Busy on={busy === "test"} text="Sending">Send a test message to the group</Busy></button>
      {!saved ? <div className="note" style={{ marginTop: 6, color: "var(--warn)" }}>Not saved yet. Press Save purchase notifications below, then you can send a test.</div> : null}
      {warning ? <div className="note" role="alert" style={{ color: "var(--bad)", marginTop: 6 }}>{warning}</div> : null}
      {!c.broadcast_on && !c.group_on ? <div className="note" style={{ marginTop: 6 }}>Both switches are off: a real purchase is not announced anywhere.</div> : null}
    </div>
    <button className="btn" disabled={busy !== null} onClick={() => void save()}><Busy on={busy === "save"} text="Saving">{em("💾 Save purchase notifications")}</Busy></button>
    <RecentSends title="Last real purchase messages" rows={data.recent ?? []} problem={lastSaleLine(data.last_sale, "purchase message")} label={(kind) => (kind === "group" ? "To the group" : "To all bot users")}
      empty="No real purchase has been announced yet. A message is made only when a customer gets a key after you switched a destination on and saved. The buyer does not get the broadcast, so buying with your own account shows you nothing." />
  </>;
}

/** Manage My Shop → Notify: the purchase message, its buttons, and where the bot announces each delivered key. */
export function NotifyTab({ base, shop }: { base: string; shop: string }) {
  const q = useAdminQuery<NotifyData>(`${base}/ctl/notify`);
  if (!q.data) return q.error ? <LoadError error={q.error} /> : <Loading />;
  if (!q.data.allowed) return <div className="card"><h3><Ic n="bell" /> Purchase notifications</h3><div className="note">This is not open for your bot yet. Ask the admin to turn it on.</div></div>;
  return <NotifyForm base={base} data={q.data} shop={shop} />;
}

// The bot owner's own premium (Telegram custom) emojis. The owner sends them to their own bot in Telegram; the bot keeps them
// for that bot only (server/src/bot/emojis.js) and this file shows them wherever the owner can use one.
import type { CSSProperties } from "react";
import { Modal, useAdmin, useAdminQuery } from "@/components/admin/core";
import { emojiToken, type BotEmoji, type EmojiData } from "@/lib/bot-design";
import { Busy, useShopAction } from "./shared";

/** This bot's saved premium emojis; an empty list while loading or when the shop's server does not have this feature yet. */
export function useBotEmojis(base: string): { emojis: BotEmoji[]; data: EmojiData | null; error: unknown } {
  const q = useAdminQuery<EmojiData>(`${base}/ctl/emojis`);
  const data = q.data && Array.isArray(q.data.emojis) ? q.data : null;
  return { emojis: data?.emojis ?? [], data, error: q.error };
}

/** One premium emoji as a small picture; the normal emoji stands in when Telegram gave no picture. */
export function EmojiPic({ emoji, size = 20 }: { emoji: BotEmoji; size?: number }) {
  return emoji.image
    ? <img src={emoji.image} alt={emoji.fallback} width={size} height={size} style={{ width: size, height: size, objectFit: "contain", verticalAlign: "-0.25em", display: "inline-block" }} />
    : <span style={{ fontSize: size * 0.85, lineHeight: 1 }}>{emoji.fallback}</span>;
}

const cell: CSSProperties = { height: 40, width: 40, padding: 0, flex: "none", display: "inline-flex", alignItems: "center", justifyContent: "center" };
/** The owner's emojis as tap targets. `picked` marks the one in use. */
export function EmojiGrid({ emojis, picked, onPick, label = "Premium emojis" }: { emojis: BotEmoji[]; picked?: number | undefined; onPick: (emoji: BotEmoji) => void; label?: string }) {
  return <div role="group" aria-label={label} style={{ display: "flex", flexWrap: "wrap", gap: 4, maxHeight: 176, overflowY: "auto" }}>{emojis.map((e) =>
    <button type="button" key={e.n} className="ib" aria-label={`Premium emoji ${e.n}`} aria-pressed={picked === e.n} title={emojiToken(e.n)}
      style={{ ...cell, ...(picked === e.n ? { borderColor: "#fff", boxShadow: "0 0 0 2px #fff" } : {}) }} onClick={() => onPick(e)}><EmojiPic emoji={e} size={24} /></button>)}</div>;
}

/** How to save emojis, in the owner's words. */
export function EmojiHowTo({ data }: { data: EmojiData | null }) {
  const bot = data?.bot_username ? `@${data.bot_username}` : "your bot";
  return <div className="note">Open {bot} in Telegram from your bot admin account{data?.admin_tg_id ? ` (ID ${data.admin_tg_id})` : ""} and send it the premium emojis you want, one by one or many in one message. Your bot answers “saved” and they appear here. They are yours only: no other shop can see or use them.</div>;
}

/** Manage My Shop → Design: the list of saved premium emojis, with how to add more and a way to remove one. */
export function EmojisCard({ base }: { base: string }) {
  const { call } = useAdmin();
  const { act, busy } = useShopAction();
  const { emojis, data, error } = useBotEmojis(base);
  if (!data) return error ? <div className="card"><h3>⭐ My premium emojis</h3><div className="note">Premium emojis open once the shop's server has received its latest update.</div></div> : null;
  return <details className="card" data-testid="emoji-library">
    <summary style={{ cursor: "pointer", listStyle: "none", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
      <h3 style={{ margin: 0 }}>⭐ My premium emojis</h3><span className="note" style={{ flex: "none" }}>{emojis.length} / {data.max} ▾</span></summary>
    <div style={{ marginTop: 10 }}>
      <EmojiHowTo data={data} />
      {emojis.length ? <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>{emojis.map((e) =>
        <div key={e.n} style={{ display: "inline-flex", alignItems: "center", gap: 4, border: "1px solid var(--line)", borderRadius: 10, padding: "4px 4px 4px 8px" }}>
          <EmojiPic emoji={e} size={24} />
          <button type="button" className="ib r" aria-label={`Remove premium emoji ${e.n}`} style={{ height: 28, padding: "0 8px", flex: "none" }} disabled={busy !== null}
            onClick={() => { if (window.confirm("Remove this emoji from your list? It stops showing wherever your bot uses it.")) void act(`del-${e.n}`, () => call("DELETE", `${base}/ctl/emojis/${e.n}`), "Emoji removed"); }}>
            <Busy on={busy === `del-${e.n}`}>✕</Busy></button></div>)}</div>
        : <div className="note" style={{ marginTop: 8 }}><b>No emoji saved yet.</b></div>}
      <div className="note" style={{ marginTop: 10 }}>Telegram shows premium emojis only when the Telegram account that owns your bot has Telegram Premium. Without it your customers see the normal emoji instead, and nothing breaks.</div>
    </div>
  </details>;
}

function PickModal({ base, onPick }: { base: string; onPick: (emoji: BotEmoji) => void }) {
  const { closeModal } = useAdmin();
  const { emojis, data } = useBotEmojis(base);
  return <Modal title="⭐ My premium emojis">
    {emojis.length ? <EmojiGrid emojis={emojis} onPick={(e) => { onPick(e); closeModal(); }} /> : <div className="note" style={{ marginBottom: 8 }}><b>No emoji saved yet.</b></div>}
    <div style={{ marginTop: 10 }}><EmojiHowTo data={data} /></div>
  </Modal>;
}
/** A small button that opens the owner's emojis and hands back the one that was tapped. */
export function EmojiPickButton({ base, onPick, label = "Pick a premium emoji" }: { base: string; onPick: (emoji: BotEmoji) => void; label?: string }) {
  const { openModal } = useAdmin();
  return <button type="button" className="ib" aria-label={label} title={label} style={{ height: 38, flex: "none", padding: "0 10px" }} onClick={() => openModal(<PickModal base={base} onPick={onPick} />)}>⭐</button>;
}

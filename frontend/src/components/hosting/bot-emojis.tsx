import { Ic } from "@/components/icon";
// Premium (Telegram custom) emojis. A bot owner sends them to their own bot in Telegram; the bot keeps them in one list shared by
// every shop (server/src/bot/emojis.js) and this file shows them wherever the owner can use one.
import { Ei } from "./emoji";
import { useState, type CSSProperties } from "react";
import { Modal, useAdmin, useAdminQuery } from "@/components/admin/core";
import { emojiToken, type BotEmoji, type EmojiData } from "@/lib/bot-design";
import { Busy, useShopAction } from "./shared";

/** The saved premium emojis this bot can use; an empty list while loading or when the shop's server does not have this feature yet. */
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

/** How many saved emojis one page shows; a list can hold hundreds. */
export const EMOJI_PAGE = 48;
/** One page of a long emoji list, with Previous / Next under it when there is more than one page. */
function usePages(emojis: BotEmoji[], start = 1) {
  const pages = Math.max(1, Math.ceil(emojis.length / EMOJI_PAGE));
  const [wanted, setPage] = useState(start);
  const page = Math.min(pages, Math.max(1, wanted));
  const shown = emojis.slice((page - 1) * EMOJI_PAGE, page * EMOJI_PAGE);
  const pager = pages > 1 ? <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 8 }}>
    <button type="button" className="ib" style={{ height: 32, padding: "0 12px" }} disabled={page <= 1} onClick={() => setPage(page - 1)}>‹ Previous</button>
    <span className="note" aria-live="polite">Page {page} of {pages}</span>
    <button type="button" className="ib" style={{ height: 32, padding: "0 12px" }} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next ›</button></div> : null;
  return { shown, pager };
}

const cell: CSSProperties = { height: 40, width: 40, padding: 0, flex: "none", display: "inline-flex", alignItems: "center", justifyContent: "center" };
/** The owner's emojis as tap targets. `picked` marks the one in use. */
export function EmojiGrid({ emojis, picked, onPick, label = "Premium emojis" }: { emojis: BotEmoji[]; picked?: number | undefined; onPick: (emoji: BotEmoji) => void; label?: string }) {
  const at = picked === undefined ? -1 : emojis.findIndex((e) => e.n === picked);
  const { shown, pager } = usePages(emojis, at < 0 ? 1 : Math.floor(at / EMOJI_PAGE) + 1);
  return <div><div role="group" aria-label={label} style={{ display: "flex", flexWrap: "wrap", gap: 4, maxHeight: 176, overflowY: "auto" }}>{shown.map((e) =>
    <button type="button" key={e.n} className="ib" aria-label={`Premium emoji ${e.n}`} aria-pressed={picked === e.n} title={emojiToken(e.n)}
      style={{ ...cell, ...(picked === e.n ? { borderColor: "var(--card)", boxShadow: "0 0 0 2px var(--txt)" } : {}) }} onClick={() => onPick(e)}><EmojiPic emoji={e} size={24} /></button>)}</div>{pager}</div>;
}

/** How to save emojis, in the owner's words. */
export function EmojiHowTo({ data }: { data: EmojiData | null }) {
  if (data?.admin) return <div className="note">Bot owners add to this list by sending premium emojis to their own bot in Telegram. Each emoji is saved once and every shop can use it. Only you can remove one; it then stops showing in every bot.</div>;
  const bot = data?.bot_username ? `@${data.bot_username}` : "your bot";
  return <div className="note">Open {bot} in Telegram from your bot admin account{data?.admin_tg_id ? ` (ID ${data.admin_tg_id})` : ""} and send it the premium emojis you want, one by one or many in one message. Your bot answers “saved” and they appear here.{data?.shared ? " This is one list shared by every shop: each emoji is saved once, and everyone can use it. Only the main admin can remove one." : " They are yours only: no other shop can see or use them."}</div>;
}

/** Manage My Shop → Design: the list of saved premium emojis, with how to add more and a way to remove one. */
export function EmojisCard({ base, adminOnly = false }: { base: string; adminOnly?: boolean }) {
  const { call } = useAdmin();
  const { act, busy } = useShopAction();
  const { emojis, data, error } = useBotEmojis(base);
  const { shown, pager } = usePages(emojis);
  // On the main admin's page the list shows only once the server shares one list between all shops.
  if (adminOnly && !data?.admin) return null;
  if (!data) return error ? <div className="card"><h3><Ic n="smile" /> My premium emojis</h3><div className="note">Premium emojis open once the shop's server has received its latest update.</div></div> : null;
  return <details className="card" data-testid="emoji-library">
    <summary style={{ cursor: "pointer", listStyle: "none", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
      <h3 style={{ margin: 0 }}><Ic n="smile" /> {data.shared ? "Premium emojis" : "My premium emojis"}</h3><span className="note" style={{ flex: "none" }}>{emojis.length} / {data.max} ▾</span></summary>
    <div style={{ marginTop: 10 }}>
      <EmojiHowTo data={data} />
      {emojis.length ? <><div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>{shown.map((e) =>
        <div key={e.n} style={{ display: "inline-flex", alignItems: "center", gap: 4, border: "1px solid var(--line)", borderRadius: 10, padding: "4px 4px 4px 8px" }}>
          <EmojiPic emoji={e} size={24} />
          {e.mine === false ? <span style={{ width: 4 }} /> : <button type="button" className="ib r" aria-label={`Remove premium emoji ${e.n}`} style={{ height: 28, padding: "0 8px", flex: "none" }} disabled={busy !== null}
            onClick={() => { if (window.confirm(data.shared ? "Remove this emoji for every shop? It stops showing wherever any bot uses it." : "Remove this emoji from your list? It stops showing wherever your bot uses it.")) void act(`del-${e.n}`, () => call("DELETE", `${base}/ctl/emojis/${e.n}`), "Emoji removed"); }}>
            <Busy on={busy === `del-${e.n}`}><Ei of="✕" plain /></Busy></button>}</div>)}</div>{pager}</>
        : <div className="note" style={{ marginTop: 8 }}><b>No emoji saved yet.</b></div>}
      <div className="note" style={{ marginTop: 10 }}>Telegram shows premium emojis only when the Telegram account that owns your bot has Telegram Premium. Without it your customers see the normal emoji instead, and nothing breaks.</div>
    </div>
  </details>;
}

function PickModal({ base, onPick }: { base: string; onPick: (emoji: BotEmoji) => void }) {
  const { closeModal } = useAdmin();
  const { emojis, data } = useBotEmojis(base);
  return <Modal title="My premium emojis">
    {emojis.length ? <EmojiGrid emojis={emojis} onPick={(e) => { onPick(e); closeModal(); }} /> : <div className="note" style={{ marginBottom: 8 }}><b>No emoji saved yet.</b></div>}
    <div style={{ marginTop: 10 }}><EmojiHowTo data={data} /></div>
  </Modal>;
}
/** A small button that opens the owner's emojis and hands back the one that was tapped. */
export function EmojiPickButton({ base, onPick, label = "Pick a premium emoji" }: { base: string; onPick: (emoji: BotEmoji) => void; label?: string }) {
  const { openModal } = useAdmin();
  return <button type="button" className="ib" aria-label={label} title={label} style={{ height: 38, flex: "none", padding: "0 10px" }} onClick={() => openModal(<PickModal base={base} onPick={onPick} />)}><Ei of="⭐" /></button>;
}

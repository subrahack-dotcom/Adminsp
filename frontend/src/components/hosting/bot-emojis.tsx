import { Ic } from "@/components/icon";
// Premium (Telegram custom) emojis. A bot owner sends them to their own bot in Telegram; the bot keeps them in one list shared by
// every shop (server/src/bot/emojis.js) and this file shows them wherever the owner can use one.
import { Ei } from "./emoji";
import { useState, type CSSProperties } from "react";
import { Modal, useAdmin, useAdminQuery } from "@/components/admin/core";
import { emojiToken, type BotEmoji, type EmojiData } from "@/lib/bot-design";
import { LoadError, Loading } from "./shared";

/** The saved premium emojis this bot can use; an empty list while loading or when the shop's server does not have this feature yet. */
export function useBotEmojis(base: string, enabled = true): { emojis: BotEmoji[]; data: EmojiData | null; error: unknown } {
  const q = useAdminQuery<EmojiData>(`${base}/ctl/emojis`, undefined, enabled);
  const data = q.data && Array.isArray(q.data.emojis) ? q.data : null;
  return { emojis: data?.emojis ?? [], data, error: q.error };
}

/** One premium emoji as a small picture; the normal emoji stands in when Telegram gave no picture. */
export function EmojiPic({ emoji, size = 20 }: { emoji: BotEmoji; size?: number }) {
  return emoji.image
    ? <img src={emoji.image} alt={emoji.fallback} width={size} height={size} style={{ width: size, height: size, objectFit: "contain", verticalAlign: "-0.25em", display: "inline-block" }} />
    : <span style={{ fontSize: size * 0.85, lineHeight: 1 }}>{emoji.fallback}</span>;
}

// A small checkered tile behind an emoji in a list or a picker, mixed from the theme's own text and card colours, so an
// all-white or all-black emoji still shows in the light theme and in the dark one. Not used inside message text.
const squares = "color-mix(in oklab, var(--txt) 38%, var(--card))";
const gaps = "color-mix(in oklab, var(--txt) 14%, var(--card))";
/** One premium emoji on the checkered tile. */
export function EmojiTile({ emoji, size = 24, faded = false }: { emoji: BotEmoji; size?: number; faded?: boolean }) {
  return <span data-testid="emoji-tile" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none", width: size + 8, height: size + 8, borderRadius: 6, opacity: faded ? 0.3 : 1,
    background: `repeating-conic-gradient(${squares} 0% 25%, ${gaps} 0% 50%) 50% / 10px 10px` }}><EmojiPic emoji={emoji} size={size} /></span>;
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

const pick: CSSProperties = { height: 32, padding: "0 10px" };
const cell: CSSProperties = { height: 40, width: 40, padding: 0, flex: "none", display: "inline-flex", alignItems: "center", justifyContent: "center" };
/** The owner's emojis as tap targets. `picked` marks the one in use. */
export function EmojiGrid({ emojis, picked, onPick, label = "Premium emojis" }: { emojis: BotEmoji[]; picked?: number | undefined; onPick: (emoji: BotEmoji) => void; label?: string }) {
  const at = picked === undefined ? -1 : emojis.findIndex((e) => e.n === picked);
  const { shown, pager } = usePages(emojis, at < 0 ? 1 : Math.floor(at / EMOJI_PAGE) + 1);
  return <div><div role="group" aria-label={label} style={{ display: "flex", flexWrap: "wrap", gap: 4, maxHeight: 176, overflowY: "auto" }}>{shown.map((e) =>
    <button type="button" key={e.n} className="ib" aria-label={`Premium emoji ${e.n}`} aria-pressed={picked === e.n} title={emojiToken(e.n)}
      style={{ ...cell, ...(picked === e.n ? { borderColor: "var(--card)", boxShadow: "0 0 0 2px var(--txt)" } : {}) }} onClick={() => onPick(e)}><EmojiTile emoji={e} size={24} /></button>)}</div>{pager}</div>;
}

/** How to save emojis, in the owner's words. */
export function EmojiHowTo({ data }: { data: EmojiData | null }) {
  if (data?.admin) return <div className="note">Bot owners also add to this list by sending premium emojis to their own bot in Telegram. Each emoji is saved once and every shop can use it. Only the main admin can remove one.</div>;
  const bot = data?.bot_username ? `@${data.bot_username}` : "your bot";
  return <div className="note">Open {bot} in Telegram from your bot admin account{data?.admin_tg_id ? ` (ID ${data.admin_tg_id})` : ""} and send it the premium emojis you want, one by one or many in one message. Your bot answers “saved” and they appear here.{data?.shared ? " This is one list shared by every shop: each emoji is saved once, and everyone can use it. Only the main admin can remove one." : " They are yours only: no other shop can see or use them."}</div>;
}

/** Marks emojis for removal; nothing is sent until the page's Save changes. */
export type EmojiRemoval = { marked: (n: number) => boolean; mark: (n: number, on: boolean) => void; count: number; busy: boolean };
/** The list of saved premium emojis, with how to add more: Manage My Shop → Design, and (`adminOnly`, already open) Admin → Telegram bots. `removal` gives each emoji a remove button. */
export function EmojisCard({ base, adminOnly = false, removal }: { base: string; adminOnly?: boolean; removal?: EmojiRemoval }) {
  const { emojis, data, error } = useBotEmojis(base);
  const { shown, pager } = usePages(emojis);
  if (adminOnly && !data) return error ? <LoadError error={error} /> : <Loading />;
  if (!data) return error ? <div className="card"><h3><Ic n="smile" /> My premium emojis</h3><div className="note">Premium emojis open once the shop's server has received its latest update.</div></div> : null;
  const marked = removal ? emojis.filter((e) => removal.marked(e.n)) : [];
  const inUse = emojis.filter((e) => (e.used ?? 0) > 0);
  const markedInUse = marked.filter((e) => (e.used ?? 0) > 0);
  return <details className="card" data-testid="emoji-library" open={adminOnly || undefined}>
    <summary style={{ cursor: "pointer", listStyle: "none", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
      <h3 style={{ margin: 0 }}><Ic n="smile" /> {data.shared ? "Premium emojis" : "My premium emojis"}</h3><span className="note" style={{ flex: "none" }}>{emojis.length} / {data.max} ▾</span></summary>
    <div style={{ marginTop: 10 }}>
      <EmojiHowTo data={data} />
      {removal && emojis.length ? <div className="note" style={{ marginTop: 8 }}>Tap ✕ on every emoji you want to remove, then press <b>Save changes</b>. Nothing is removed before that.</div> : null}
      {removal && emojis.length ? <div role="group" aria-label="Select emojis" style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
        <button type="button" className="ib" style={pick} disabled={removal.busy || marked.length === emojis.length} onClick={() => emojis.forEach((e) => removal.mark(e.n, true))}>Select all ({emojis.length})</button>
        {data.counts_use && inUse.length ? <button type="button" className="ib" style={pick} disabled={removal.busy || !markedInUse.length} onClick={() => markedInUse.forEach((e) => removal.mark(e.n, false))}>Unselect used ({inUse.length})</button> : null}
        <button type="button" className="ib" style={pick} disabled={removal.busy || !marked.length} onClick={() => marked.forEach((e) => removal.mark(e.n, false))}>Unselect all</button>
      </div> : null}
      {removal && data.counts_use && emojis.length ? <div className="note" data-testid="emoji-use" style={{ marginTop: 8 }}>{inUse.length
        ? <><b>{inUse.length === 1 ? "1 emoji is" : `${inUse.length} emojis are`} in use</b> in a bot (its design, a category or a product, or chosen under Emoji design) and carry an <b>In use</b> label. To remove only the others, press <b>Select all</b>, then <b>Unselect used</b>.</>
        : <>No saved emoji is in use in any bot right now.</>}</div> : null}
      {emojis.length ? <><div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>{shown.map((e) => {
        const gone = removal?.marked(e.n) ?? false;
        const used = removal ? e.used ?? 0 : 0;
        return <div key={e.n} title={used ? `In use in ${used === 1 ? "1 bot" : `${used} bots`}` : undefined} style={{ display: "inline-flex", alignItems: "center", gap: 4, border: `1px ${gone ? "dashed var(--bad)" : "solid var(--line)"}`, borderRadius: 10, padding: 4 }}>
          <EmojiTile emoji={e} size={24} faded={gone} />
          {used ? <span style={{ fontSize: 10, fontWeight: 700, lineHeight: 1, color: gone ? "var(--bad)" : "var(--txt)", whiteSpace: "nowrap" }}>In use</span> : null}
          {removal ? <button type="button" className={gone ? "ib" : "ib r"} aria-label={`${gone ? "Keep" : "Remove"} premium emoji ${e.n}${used ? " (in use)" : ""}`} style={{ height: 28, padding: "0 8px", flex: "none" }} disabled={removal.busy}
            onClick={() => removal.mark(e.n, !gone)}>{gone ? <Ic n="undo" /> : <Ei of="✕" plain />}</button> : null}</div>; })}</div>{pager}</>
        : <div className="note" style={{ marginTop: 8 }}><b>No emoji saved yet.</b></div>}
      {markedInUse.length ? <div className="note" role="alert" style={{ marginTop: 10, color: "var(--bad)" }}><b>{markedInUse.length === 1 ? "1 selected emoji is" : `${markedInUse.length} selected emojis are`} in use in a bot.</b> Removing {markedInUse.length === 1 ? "it" : "them"} makes {markedInUse.length === 1 ? "it" : "them"} disappear from that bot. Press <b>Unselect used</b> to keep {markedInUse.length === 1 ? "it" : "them"} and remove only the others.</div> : null}
      {removal?.count ? <div className="note" role="status" style={{ marginTop: 10, color: "var(--bad)" }}>{removal.count === 1 ? "1 emoji" : `${removal.count} emojis`} will be removed for every shop and stop showing in every bot when you press Save changes.</div> : null}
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

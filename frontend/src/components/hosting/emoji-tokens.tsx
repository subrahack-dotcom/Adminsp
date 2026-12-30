// {e<n>} in a message the owner or the admin types is their saved premium emoji number n (server/src/bot/auto-emojis.js `tokenBodies`).
// This file adds one where the cursor is and shows a typed message with the emojis as pictures.
import { Fragment, type RefObject } from "react";
import { Modal, useAdmin } from "@/components/admin/core";
import { emojiToken, type BotEmoji } from "@/lib/bot-design";
import { EmojiGrid, EmojiHowTo, EmojiPic, useBotEmojis } from "./bot-emojis";
import { Ei } from "./emoji";

/** `text` with `piece` put where the cursor of `box` is (over what is selected), or at the end when the box was never touched. */
export function insertAtCursor(box: RefObject<HTMLTextAreaElement | null>, text: string, piece: string): string {
  const el = box.current, from = el?.selectionStart ?? text.length, to = el?.selectionEnd ?? text.length;
  return `${text.slice(0, from)}${piece}${text.slice(to)}`;
}

/** A typed message as it will look: each {e<n>} as its premium emoji. As in the bot, a number that is not saved shows nothing (until the list is read, the code stays). */
export function TokenText({ text, emojis, loaded = true }: { text: string; emojis: BotEmoji[]; loaded?: boolean }) {
  // Split on {e12}: the odd pieces are emoji numbers.
  return <>{text.split(/\{e(\d{1,6})\}/).map((piece, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{piece}</Fragment>;
    const emoji = emojis.find((e) => e.n === Number(piece));
    return emoji ? <span key={i} data-emoji={emoji.n}><EmojiPic emoji={emoji} size={18} /></span> : loaded ? null : <Fragment key={i}>{emojiToken(Number(piece))}</Fragment>;
  })}</>;
}

function TokenModal({ base, onPick }: { base: string; onPick: (emoji: BotEmoji) => void }) {
  const { closeModal } = useAdmin();
  const { emojis, data, error } = useBotEmojis(base);
  return <Modal title="Add premium emoji">
    {!data ? <div className="note">{error ? "The saved emojis could not be read. Close this and try again." : "Loading saved emojis…"}</div>
      : emojis.length ? <>
        <div className="note" style={{ marginBottom: 8 }}>Tap a premium emoji to add it where your cursor is. It appears in the message as a short code like {emojiToken(emojis[0]?.n ?? 1)}; the preview shows how it really looks.</div>
        <EmojiGrid emojis={emojis} label="Add a premium emoji to the message" onPick={(e) => { onPick(e); closeModal(); }} />
      </> : <div className="note" style={{ marginBottom: 8 }}><b>No emoji saved yet.</b></div>}
    {data ? <div style={{ marginTop: 10 }}><EmojiHowTo data={data} /></div> : null}
  </Modal>;
}

/** "Add premium emoji": opens the saved premium emojis and hands back the one that was tapped. */
export function AddPremiumEmoji({ base, onPick, disabled = false }: { base: string; onPick: (emoji: BotEmoji) => void; disabled?: boolean }) {
  const { openModal } = useAdmin();
  return <button type="button" className="ib" style={{ height: 34, padding: "0 12px" }} disabled={disabled} onClick={() => openModal(<TokenModal base={base} onPick={onPick} />)}><Ei of="⭐" /> Add premium emoji</button>;
}

/** The reminder under a message that can carry premium emojis. */
export const PremiumNote = () => <div className="note" style={{ marginTop: 6 }}>A bot whose owner has no Telegram Premium shows the normal emoji instead, and the rest of the message looks the same.</div>;

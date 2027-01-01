// Telegram's text styles in a message a person writes for a bot: the row of style buttons over the message box, and the message
// shown the way Telegram will show it (rules in src/lib/rich-text.ts, the same as the server's).
import { useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useAdmin } from "@/components/admin/core";
import { emojiToken, type BotEmoji, type TextPart } from "@/lib/bot-design";
import { STYLE_BUTTONS, isLink, linkTags, wrapText } from "@/lib/rich-text";
import { EmojiPic } from "./bot-emojis";

const BLUE = "#6ab3f3";
const LOOK: Record<string, CSSProperties> = { bold: { fontWeight: 800 }, italic: { fontStyle: "italic" }, underline: { textDecoration: "underline" }, strike: { textDecoration: "line-through" },
  mono: { fontFamily: "monospace" }, block: { fontFamily: "monospace" }, quote: { borderLeft: `3px solid ${BLUE}`, paddingLeft: 5 }, fold: { borderLeft: `3px solid ${BLUE}`, paddingLeft: 5 }, spoiler: { background: "rgba(128,128,128,.45)", borderRadius: 4, padding: "0 4px" } };

/**
 * The style buttons of a message box. A tap puts the style around the selected words, or an empty one where the cursor is.
 * `box` is the message box, `text` what it holds, `max` how long it may get; `onChange` gets the new text.
 */
export function FormatBar({ box, text, max, onChange }: { box: RefObject<HTMLTextAreaElement | null>; text: string; max: number; onChange: (text: string) => void }) {
  const { toast } = useAdmin();
  function wrap(open: string, close: string) {
    const el = box.current, from = el?.selectionStart ?? text.length, to = el?.selectionEnd ?? text.length;
    const next = wrapText(text, from, to, open, close);
    if (next.text.length > max) return toast(`This message can have at most ${max} characters`, "bad");
    onChange(next.text);
    // Typing goes on inside the new style, once the box holds the new text.
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(next.cursor, next.cursor); });
  }
  function link() {
    const address = window.prompt("Link address, starting with https://", "https://");
    if (address === null) return;
    if (!isLink(address)) return toast("The link must start with https://", "bad");
    const tags = linkTags(address);
    wrap(tags.open, tags.close);
  }
  return <div data-testid="format-bar">
    <div role="toolbar" aria-label="Text style" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      {STYLE_BUTTONS.map((b) => <button type="button" key={b.id} className="chip" title={b.help} aria-label={b.help} style={{ textTransform: "none", ...LOOK[b.id] }} onClick={() => wrap(b.open, b.close)}>{b.label}</button>)}
      <button type="button" className="chip" title="A link on the selected words" style={{ textTransform: "none", textDecoration: "underline" }} onClick={link}>Link</button>
    </div>
    <div className="note" style={{ marginTop: 6 }}>Select some words, then tap a style. Monospace can be copied with one tap in Telegram. An Expand quote is shown short and opens when it is tapped.</div>
  </div>;
}

/** Words hidden until they are tapped, as in Telegram. */
function Spoiler({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(false);
  return <span role="button" tabIndex={0} data-style="spoiler" aria-label={shown ? "Hide the spoiler" : "Show the spoiler"} title="Spoiler: tap to show or hide" onClick={() => setShown(!shown)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setShown(!shown); } }}
    style={{ cursor: "pointer", borderRadius: 4, ...(shown ? {} : { filter: "blur(4px)", background: "rgba(128,128,128,.35)" }) }}>{children}</span>;
}

/** A quote. One that opens and closes starts short, as Telegram shows it, with a button that opens it. */
function Quote({ fold, children }: { fold: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <blockquote data-style={fold ? "expand-quote" : "quote"} style={{ margin: "3px 0", padding: "4px 8px", borderLeft: `3px solid ${BLUE}`, borderRadius: 6, background: "rgba(106,179,243,.14)" }}>
    <div style={fold && !open ? { maxHeight: "4.2em", overflow: "hidden" } : undefined}>{children}</div>
    {fold ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} style={{ border: 0, background: "none", padding: 0, marginTop: 2, color: BLUE, fontSize: 12, fontWeight: 700, cursor: "pointer" }}>{open ? "Show less ▴" : "Show more ▾"}</button> : null}
  </blockquote>;
}

/**
 * A written message as Telegram will show it: its styles, and each {e<n>} as its premium emoji. As in the bot, a number that is
 * not saved shows nothing (until the list is read, `loaded` false, the code stays). Put it in a box that keeps line breaks.
 */
export function RichView({ parts, emojis, loaded = true }: { parts: TextPart[]; emojis: BotEmoji[]; loaded?: boolean }) {
  const piece = (p: TextPart, key: number, afterBlock: boolean): ReactNode => {
    if (p.emoji) {
      const emoji = emojis.find((e) => e.n === p.emoji);
      return emoji ? <span key={key} data-emoji={emoji.n}><EmojiPic emoji={emoji} size={18} /></span> : loaded ? null : <span key={key}>{emojiToken(p.emoji)}</span>;
    }
    // Telegram starts the words after a quote or a block on a new line by itself.
    const text = afterBlock && p.text.startsWith("\n") ? p.text.slice(1) : p.text;
    const decoration = [p.underline || p.href ? "underline" : "", p.strike ? "line-through" : ""].join(" ").trim();
    const style: CSSProperties = { fontWeight: p.bold ? 800 : 400, fontStyle: p.italic ? "italic" : "normal", textDecoration: decoration || "none", ...(p.code || p.pre ? { fontFamily: "monospace", color: "#7ec8f5" } : {}),
      ...(p.pre ? { display: "block", padding: "6px 8px", margin: "3px 0", borderRadius: 6, background: "rgba(0,0,0,.28)", overflowX: "auto" } : {}), ...(p.href ? { color: BLUE } : {}) };
    const words = p.href ? <a href={p.href} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>{text}</a> : text;
    return <span key={key} style={style} {...(p.code ? { "data-style": "mono" } : p.pre ? { "data-style": "block" } : {})}>{p.spoiler ? <Spoiler>{words}</Spoiler> : words}</span>;
  };
  const out: ReactNode[] = [];
  let afterBlock = false;
  for (let i = 0; i < parts.length;) {
    const first = parts[i];
    if (!first) break;
    if (first.quote === undefined) { out.push(piece(first, i, afterBlock)); afterBlock = first.pre === true; i += 1; continue; }
    let end = i;
    while (parts[end]?.quote === first.quote) end += 1;
    out.push(<Quote key={i} fold={first.fold === true}>{parts.slice(i, end).map((p, n) => piece(p, n, false))}</Quote>);
    afterBlock = true;
    i = end;
  }
  return <>{out}</>;
}

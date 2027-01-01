// Owner's rule (2026-12-30): the main admin writes each admin alert himself: the words, the emojis and, as {e<n>}, the saved
// premium emoji he wants at a place. An alert he did not design goes out as the standard one (server/src/bot/alerts.js).
import { useRef, useState } from "react";
import { Ic } from "@/components/icon";
import { useBotEmojis } from "@/components/hosting/bot-emojis";
import { AddPremiumEmoji, PremiumNote, TokenText, insertAtCursor } from "@/components/hosting/emoji-tokens";
import { Busy, useShopAction } from "@/components/hosting/shared";
import { alertPreview, type AlertDesignData, type AlertDesignKind } from "@/lib/admin-alerts";
import { emojiToken, textParts } from "@/lib/bot-design";
import { FormatBar, RichView } from "@/components/hosting/rich-text";
import { useAdmin, useAdminQuery } from "./core";

const BASE = "/hosted-bots/default-design";
const PATH = `${BASE}/ctl/alerts/design`;

function Editor({ kind, max, tokens, styles }: { kind: AlertDesignKind; max: number; tokens: boolean; /** the server reads text styles in an alert */ styles: boolean }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const [text, setText] = useState(kind.text);
  const box = useRef<HTMLTextAreaElement>(null);
  // The pictures are read only when a premium emoji is named, so the page opens fast.
  const { emojis, data } = useBotEmojis(BASE, tokens && /\{e\d{1,6}\}/.test(text));
  function insert(piece: string) {
    const next = insertAtCursor(box, text, piece);
    if (next.length > max) return toast(`An alert can have at most ${max} characters`, "bad");
    setText(next);
  }
  async function save() {
    if (!text.trim()) return toast("Write the alert message first, or press Back to standard", "bad");
    await act("save", () => call("POST", PATH, { body: { kind: kind.id, text } }), "Alert saved");
  }
  async function standard() {
    if (await act("standard", () => call("POST", PATH, { body: { kind: kind.id, text: null } }), "The standard alert is back")) setText(kind.default_text);
  }
  return <div style={{ borderTop: "1px solid var(--line)", marginTop: 10, paddingTop: 10 }} data-testid="alert-editor">
    <span className="lbl">{kind.label}</span>
    <textarea ref={box} className="tx" maxLength={max} aria-label={`Alert message: ${kind.label}`} style={{ minHeight: 220, paddingTop: 10 }} value={text} onChange={(e) => setText(e.target.value)} />
    <div className="note" style={{ textAlign: "right", margin: "4px 0 8px" }}>{text.length} / {max}</div>
    {styles ? <div style={{ marginBottom: 10 }}><FormatBar box={box} text={text} max={max} onChange={setText} /></div> : null}
    <div className="note" style={{ marginBottom: 6 }}>Tap a word to add it where your cursor is. It is replaced with the real value in every alert; a line whose value is missing for an event is left out:</div>
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{kind.fields.map((f) => <button type="button" key={f.key} className="chip" style={{ textTransform: "none" }} title={f.help} onClick={() => insert(`{${f.key}}`)}>{`{${f.key}}`}</button>)}</div>
    <div className="note" style={{ marginTop: 6 }}>{kind.fields.map((f) => `{${f.key}} = ${f.help}`).join(" · ")}</div>
    {tokens ? <div style={{ marginTop: 10 }}><AddPremiumEmoji base={BASE} disabled={busy !== null} onPick={(e) => insert(emojiToken(e.n))} /><PremiumNote /></div> : null}
    <span className="lbl" style={{ marginTop: 12 }}>Preview</span>
    <div className="card" style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }} data-testid="alert-preview">{!text.trim() ? "…" : styles ? <RichView parts={textParts(alertPreview(text, kind.fields))} emojis={emojis} loaded={!tokens || Boolean(data)} /> : <TokenText text={alertPreview(text, kind.fields)} emojis={emojis} loaded={Boolean(data)} />}</div>
    <button type="button" className="btn" style={{ marginTop: 10 }} disabled={busy !== null} onClick={() => void save()}><Busy on={busy === "save"} text="Saving…">Save alert</Busy></button>
    <button type="button" className="ib" style={{ marginTop: 8, height: 34, padding: "0 12px" }} disabled={busy !== null || (!kind.custom && text === kind.default_text)} onClick={() => void standard()}><Busy on={busy === "standard"} text="Putting back…">Back to standard</Busy></button>
  </div>;
}

/** Admin → Telegram bots → Alert design: the message of each admin alert, written by the main admin. Hidden on a server without this feature. */
export function AlertDesign() {
  const { role } = useAdmin();
  const q = useAdminQuery<AlertDesignData>(PATH);
  const [open, setOpen] = useState<string | null>(null);
  const kinds = Array.isArray(q.data?.kinds) ? q.data.kinds : null;
  if (!kinds || !q.data) return null;
  const main = role === "admin";
  const max = q.data.max_text ?? 1500;
  const editing = main ? kinds.find((k) => k.id === open) : undefined;
  return <div className="card" data-testid="alert-design">
    <h3><Ic n="bell" /> Alert design</h3>
    <div className="note" style={{ marginBottom: 8 }}>Write the message of each admin alert yourself: the words, the emojis and the premium emoji you want at a place. An alert you did not change goes out as the standard one.</div>
    <ul aria-label="Alert design" style={{ listStyle: "none", margin: 0, padding: 0 }}>{kinds.map((k) =>
      <li key={k.id} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", alignItems: "center", gap: 8, borderTop: "1px solid var(--line)", padding: "6px 0" }}>
        <span style={{ minWidth: 0 }}><b>{k.label}</b><div className="note">{k.custom ? "Your design" : "Standard"}</div></span>
        {main ? <button type="button" className="ib" style={{ height: 32, padding: "0 12px" }} aria-label={`${open === k.id ? "Close" : "Edit"} alert: ${k.label}`} aria-expanded={open === k.id} onClick={() => setOpen(open === k.id ? null : k.id)}>{open === k.id ? "Close" : "Edit"}</button> : null}
      </li>)}</ul>
    {editing ? <Editor key={editing.id} kind={editing} max={max} tokens={q.data.emoji_tokens === true} styles={q.data.text_styles === true} /> : null}
    {main ? null : <div className="note" style={{ marginTop: 8 }}>Only the main admin can change these.</div>}
  </div>;
}

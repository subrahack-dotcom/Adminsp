import { Ic } from "@/components/icon";
import { BUTTON_COLORS, BUTTON_KINDS, buttonText, type ButtonColor, type NotifyButton } from "@/lib/purchase-notify";
import type React from "react";
import { em, Ei } from "./emoji";

/** The link buttons under a bot message (a purchase notification or a broadcast): name, what it does, and its username or link. */
export function ButtonsEditor({ buttons, max, colors = [], onChange }: { buttons: NotifyButton[]; max: number; colors?: string[]; onChange: (next: NotifyButton[]) => void }) {
  // Colours need the new server; an older one does not list any, so the choice stays hidden there.
  const offered = BUTTON_COLORS.filter((c) => colors.includes(c.id));
  const setColor = (i: number, color: ButtonColor | null) => onChange(buttons.map((b, n) => {
    if (n !== i) return b;
    const { color: _old, ...rest } = b;
    return color ? { ...rest, color } : rest;
  }));
  const setButton = (i: number, patch: Partial<NotifyButton>) => onChange(buttons.map((b, n) => (n === i ? { ...b, ...patch } : b)));
  return <div className="card"><h3><Ic n="tap" /> Buttons under the message</h3>
    <div className="note" style={{ marginBottom: 8 }}>Up to {max} buttons. Each one opens your bot, a chat with a username, or any link you choose.</div>
    {buttons.map((b, i) => <div className="card" style={{ margin: "0 0 8px" }} key={i}>
      <span className="lbl">Button {i + 1} name</span><input className="tx" aria-label={`Button ${i + 1} name`} maxLength={40} placeholder="Buy now" value={b.label} onChange={(e) => setButton(i, { label: e.target.value })} />
      <span className="lbl">What it does</span><select className="sel" aria-label={`Button ${i + 1} action`} value={b.kind} onChange={(e) => { const kind = BUTTON_KINDS.find(([k]) => k === e.target.value)?.[0]; if (kind) setButton(i, { kind, value: "" }); }}>
        {BUTTON_KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select>
      {b.kind === "bot" ? <div className="note" style={{ marginTop: 6 }}>Opens your bot and starts it.</div> : <>
        <span className="lbl">{b.kind === "dm" ? "Telegram username" : "Link"}</span>
        <input className="tx" aria-label={`Button ${i + 1} ${b.kind === "dm" ? "username" : "link"}`} autoCapitalize="off" autoComplete="off" maxLength={200} placeholder={b.kind === "dm" ? "@yourusername" : "https://t.me/yourchannel"} value={b.value} onChange={(e) => setButton(i, { value: e.target.value })} /></>}
      {offered.length ? <><span className="lbl">Button color</span>
        <div role="group" aria-label={`Button ${i + 1} color`} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {[{ id: null, label: "Default", shade: "#6b7280" }, ...offered].map((c) => {
            const picked = (b.color ?? null) === c.id;
            // The chosen colour is filled in, ticked and ringed; the others stay dark with only a small dot.
            return <button type="button" key={c.label} className="chip" aria-pressed={picked} data-picked={picked ? "yes" : "no"} onClick={() => setColor(i, c.id)}
              style={{ textTransform: "none", padding: "8px 12px", display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 800,
                ...(picked ? { background: c.shade, borderColor: "var(--card)", color: c.id === "yellow" ? "#1a1205" : "#fff", boxShadow: `0 0 0 2px var(--txt), 0 0 12px ${c.shade}`, transform: "scale(1.06)" } : { opacity: 0.6 }) }}>
              {picked ? <Ei of="✓" plain /> : <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: 12, background: c.shade, flex: "0 0 auto" }} />}{c.label}</button>;
          })}
        </div>
        <div className="note" style={{ marginTop: 8 }}>Selected color: <b>{offered.find((c) => c.id === b.color)?.label ?? "Default"}</b></div>
        {b.color === "yellow" ? <div className="note" style={{ marginTop: 6 }}>Telegram has no yellow button, so a yellow dot is shown before the button's name.</div> : null}</> : null}
      <button className="ib r" style={{ marginTop: 10, height: 34, padding: "0 12px" }} onClick={() => onChange(buttons.filter((_, n) => n !== i))}>Remove button {i + 1}</button>
    </div>)}
    {buttons.length < max ? <button className="ib" style={{ height: 38, padding: "0 12px" }} onClick={() => onChange([...buttons, { label: "", kind: "bot", value: "" }])}>{em("➕ Add a button")}</button> : null}
  </div>;
}

/** The buttons as they will look under the message in Telegram, each in its chosen colour. */
export function ButtonsPreview({ buttons, testId, style }: { buttons: NotifyButton[]; testId?: string; style?: React.CSSProperties }) {
  if (!buttons.length) return null;
  return <div style={{ display: "flex", gap: 6, ...style }} {...(testId ? { "data-testid": testId } : {})}>{buttons.map((b, i) => {
    const shade = BUTTON_COLORS.find((c) => c.id === b.color && c.id !== "yellow")?.shade;
    return <span key={i} className="chip on" data-color={b.color ?? "default"} style={{ flex: "1 1 0", textAlign: "center", textTransform: "none", ...(shade ? { background: shade, borderColor: shade, color: "#fff" } : {}) }}>{buttonText(b)} <Ei of="↗" plain /></span>;
  })}</div>;
}

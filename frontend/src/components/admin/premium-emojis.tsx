import { useState } from "react";
import { EmojisCard, type EmojiRemoval } from "@/components/hosting/bot-emojis";
import { Busy, useShopAction } from "@/components/hosting/shared";
import { Ei, SaveSwitches, useAdmin, useSwitches } from "./core";

const BASE = "/hosted-bots/default-design";
/** What the server did with a pack (`loadEmojiPack` in server/src/bot/emojis.js). */
type PackResult = { title: string; found: number; added: number; already: number; full: number; total: number; max: number };

/** Admin → Telegram bots: load a whole Telegram emoji pack by its link, and see or remove the saved emojis every shop shares. */
export function PremiumEmojis() {
  const { call, toast, role } = useAdmin();
  const { act, busy } = useShopAction();
  const [link, setLink] = useState("");
  const [result, setResult] = useState<PackResult | null>(null);
  const [open, setOpen] = useState(false);   // the list carries hundreds of pictures, so it is read only when asked for
  // Owner's rule: an emoji is first marked, and only Save changes removes it. Kept here, so hiding the list does not lose the marks.
  const marks = useSwitches((changes) => call("POST", `${BASE}/ctl/emojis/remove`, { body: { numbers: changes.map(([n]) => Number(n)) } }), "Emojis removed");
  const removal: EmojiRemoval = { marked: (n) => marks.bind(String(n), false).on, mark: (n, on) => marks.bind(String(n), false).onChange(on), count: marks.count, busy: marks.busy };
  async function load() {
    if (!link.trim()) return toast("Paste the pack link first", "bad");
    setResult(null);
    const done = await act("pack", async () => { setResult(await call<PackResult>("POST", `${BASE}/ctl/emojis/pack`, { body: { link: link.trim() } })); }, "Pack loaded");
    if (done) setLink("");
  }
  return <>
    <div className="sec">Premium emojis</div>
    {role === "admin" ? <div className="card">
      <h3><Ei n="plus" /> Load emoji pack</h3>
      <div className="note" style={{ marginBottom: 8 }}>Paste a Telegram emoji pack link. Every emoji in it is saved for all shops; ones you already have are skipped.</div>
      <form onSubmit={(e) => { e.preventDefault(); void load(); }}>
        <input className="tx" type="text" inputMode="url" aria-label="Emoji pack link" placeholder="https://t.me/addemoji/PackName" maxLength={300} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" value={link} onChange={(e) => setLink(e.target.value)} />
        <button type="submit" className="btn" disabled={busy !== null}><Busy on={busy === "pack"} text="Loading pack…">Load pack</Busy></button>
      </form>
      {result ? <div className="note" role="status" style={{ marginTop: 10, overflowWrap: "anywhere" }}>
        <b>{result.title}</b>: {result.added} of {result.found} emojis added{result.already ? `, ${result.already} already saved` : ""}. Total {result.total} / {result.max}.
        {result.full ? <div style={{ color: "var(--bad)" }}>{result.full} did not fit: the list is full. Remove some emojis, then load the pack again.</div> : null}
      </div> : null}
    </div> : null}
    <button type="button" className="ib" aria-expanded={open} style={{ marginBottom: 10 }} onClick={() => setOpen(!open)}>{open ? "Hide saved emojis" : "Show saved emojis"}</button>
    {open ? <EmojisCard base={BASE} adminOnly {...(role === "admin" ? { removal } : {})} /> : null}
    <SaveSwitches switches={marks} />
  </>;
}

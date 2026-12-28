import { useState } from "react";
import { Ic } from "@/components/icon";
import { EmojisCard, type EmojiRemoval } from "@/components/hosting/bot-emojis";
import { Busy, useShopAction } from "@/components/hosting/shared";
import { Ei, SaveSwitches, useAdmin, useAdminQuery, useSwitches } from "./core";

const BASE = "/hosted-bots/default-design";
/** What the server did with a pack (`loadEmojiPack` in server/src/bot/emojis.js). */
type PackResult = { title: string; found: number; added: number; already: number; full: number; total: number; max: number; /** emojis of this pack still without a picture; missing on an older server */ missing?: number };
/** How many saved emojis have no picture (`pictureCount`), and one step of fetching them (`fetchMissingPictures`). */
type PictureCount = { missing: number; total: number };
type PictureStep = PictureCount & { fixed: number; none: number; failed: number; next: number | null };
const MAX_STEPS = 20;   // the list holds 500 emojis and one step looks at 60, so this is never reached; it only stops a loop that cannot end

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
  // A picture Telegram did not give in time leaves the normal emoji on the website. The count is missing on a server without this feature.
  const count = useAdminQuery<PictureCount>(`${BASE}/ctl/emojis/pictures`, undefined, role === "admin");
  const missing = typeof count.data?.missing === "number" ? count.data.missing : null;
  const [fetched, setFetched] = useState<{ fixed: number; none: number; failed: number } | null>(null);
  async function fetchPictures() {
    setFetched(null);
    await act("pictures", async () => {
      const sum = { fixed: 0, none: 0, failed: 0 };
      let after: number | null = 0;
      for (let step = 0; after !== null && step < MAX_STEPS; step += 1) {
        const done: PictureStep = await call<PictureStep>("POST", `${BASE}/ctl/emojis/pictures`, { body: { after } });
        sum.fixed += done.fixed; sum.none += done.none; sum.failed += done.failed;
        after = done.next;
      }
      setFetched(sum);
    });
  }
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
        {result.missing ? <div>{result.missing} of them have no picture yet. Press <b>Fetch missing pictures</b> below.</div> : null}
      </div> : null}
    </div> : null}
    {role === "admin" && missing !== null && (missing > 0 || fetched) ? <div className="card" data-testid="emoji-pictures">
      <h3><Ic n="smile" /> Emoji pictures</h3>
      {missing > 0 ? <>
        <div className="note" style={{ marginBottom: 8 }}><b>{missing} of {count.data?.total ?? 0}</b> saved emojis have no picture, so they show as a normal emoji here. In Telegram they are still premium.</div>
        <button type="button" className="btn" disabled={busy !== null} onClick={() => void fetchPictures()}><Busy on={busy === "pictures"} text="Fetching pictures…">Fetch missing pictures</Busy></button>
      </> : <div className="note"><b>Every saved emoji has its picture.</b></div>}
      {fetched ? <div className="note" role="status" style={{ marginTop: 10 }}>
        {fetched.fixed === 1 ? "1 picture fetched." : `${fetched.fixed} pictures fetched.`}
        {fetched.failed ? <div style={{ color: "var(--bad)" }}>{fetched.failed} could not be fetched: Telegram was busy. Press the button again in a minute.</div> : null}
        {fetched.none ? <div>{fetched.none} have no still picture in Telegram, so they keep showing as a normal emoji here.</div> : null}
      </div> : null}
    </div> : null}
    <button type="button" className="ib" aria-expanded={open} style={{ marginBottom: 10 }} onClick={() => setOpen(!open)}>{open ? "Hide saved emojis" : "Show saved emojis"}</button>
    {open ? <EmojisCard base={BASE} adminOnly {...(role === "admin" ? { removal } : {})} /> : null}
    <SaveSwitches switches={marks} />
  </>;
}

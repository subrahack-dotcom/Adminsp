import { useState } from "react";
import { Ic } from "@/components/icon";
import { EmojisCard, type EmojiRemoval } from "@/components/hosting/bot-emojis";
import { Busy, useShopAction } from "@/components/hosting/shared";
import { AlertDesign } from "./alert-design";
import { EmojiDesign } from "./emoji-design";
import { Ei, SaveSwitches, useAdmin, useAdminQuery, useSwitches } from "./core";

const BASE = "/hosted-bots/default-design";
/** What the server did with a pack (`loadEmojiPack` in server/src/bot/emojis.js). */
type PackResult = { title: string; found: number; added: number; already: number; full: number; total: number; max: number; /** emojis of this pack still without a picture; missing on an older server */ missing?: number };
/** How many saved emojis have no picture, and the list's limit with its range (`pictureCount`). The limit is missing on an older server. */
type PictureCount = { missing: number; total: number; max?: number; max_low?: number; /** null: no upper end */ max_high?: number | null };
/** An emoji still without a picture, and why; `again` means a later try can get it. */
type Problem = { n: number; fallback: string; again: boolean; why: string };
/** One step of fetching the pictures (`fetchMissingPictures`); an older server names no problems. */
type PictureStep = PictureCount & { fixed: number; none: number; failed: number; next: number | null; problems?: Problem[] };
type Fetched = { fixed: number; none: number; failed: number; problems: Problem[] | null };
/** One step looks at 60 emojis, so a list of any size is finished within this; it only stops a loop that cannot end. */
const maxSteps = (total: number) => Math.ceil(total / 60) + 2;

/** Admin → Telegram bots: load a whole Telegram emoji pack by its link, set how many the list holds, and see or remove the saved emojis every shop shares. */
export function PremiumEmojis() {
  const { call, toast, role } = useAdmin();
  const { act, busy } = useShopAction();
  const [link, setLink] = useState("");
  const [result, setResult] = useState<PackResult | null>(null);
  const [open, setOpen] = useState(false);   // the list carries hundreds of pictures, so it is read only when asked for
  // Owner's rule: an emoji is first marked, and only Save changes removes it. Kept here, so hiding the list does not lose the marks.
  const marks = useSwitches(async (changes) => {
    // "Select all" can mark a very long list, so it goes in parts a server of any age accepts.
    const numbers = changes.map(([n]) => Number(n));
    for (let at = 0; at < numbers.length; at += 1000) await call("POST", `${BASE}/ctl/emojis/remove`, { body: { numbers: numbers.slice(at, at + 1000) } });
  }, "Emojis removed");
  const removal: EmojiRemoval = { marked: (n) => marks.bind(String(n), false).on, mark: (n, on) => marks.bind(String(n), false).onChange(on), count: marks.count, busy: marks.busy };
  // A picture Telegram did not give in time leaves the normal emoji on the website. The count is missing on a server without this feature.
  const count = useAdminQuery<PictureCount>(`${BASE}/ctl/emojis/pictures`, undefined, role === "admin");
  const missing = typeof count.data?.missing === "number" ? count.data.missing : null;
  const { max, max_low: low, max_high: high, total = 0 } = count.data ?? {};
  const [limit, setLimit] = useState<string | null>(null);   // what is being typed; the saved limit until then
  const [fetched, setFetched] = useState<Fetched | null>(null);
  async function fetchPictures() {
    setFetched(null);
    await act("pictures", async () => {
      const sum: Fetched = { fixed: 0, none: 0, failed: 0, problems: null };
      let after: number | null = 0;
      let steps = maxSteps(total);
      for (let step = 0; after !== null && step < steps; step += 1) {
        const done: PictureStep = await call<PictureStep>("POST", `${BASE}/ctl/emojis/pictures`, { body: { after } });
        sum.fixed += done.fixed; sum.none += done.none; sum.failed += done.failed;
        if (done.problems) sum.problems = [...(sum.problems ?? []), ...done.problems];
        steps = Math.max(steps, maxSteps(done.total));
        after = done.next;
      }
      setFetched(sum);
    });
  }
  async function saveLimit(from: number, to: number | null, text: string) {
    const value = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < from || (to !== null && value > to)) return toast(to === null ? `Enter a whole number, ${from} or more` : `Enter a whole number from ${from} to ${to}`, "bad");
    const done = await act("limit", () => call("POST", `${BASE}/ctl/emojis/limit`, { body: { max: value } }), "Emoji limit saved");
    if (done) setLimit(null);
  }
  async function load() {
    if (!link.trim()) return toast("Paste the pack link first", "bad");
    setResult(null);
    const done = await act("pack", async () => { setResult(await call<PackResult>("POST", `${BASE}/ctl/emojis/pack`, { body: { link: link.trim() } })); }, "Pack loaded");
    if (done) setLink("");
  }
  // The ones worth trying again come first. A server names at most 30 in one step, so some may only be counted.
  const problems = fetched?.problems ? fetched.problems.toSorted((a, b) => Number(b.again) - Number(a.again)) : [];
  const unnamed = fetched?.problems ? Math.max(0, fetched.failed + fetched.none - fetched.problems.length) : 0;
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
    {role === "admin" && max !== undefined && low !== undefined && high !== undefined ? <div className="card" data-testid="emoji-limit">
      <h3><Ic n="sliders" /> Emoji limit</h3>
      <div className="note" style={{ marginBottom: 8 }}><b>{total} of {max}</b> saved. {high === null ? `Choose any limit from ${low} up; there is no upper limit.` : `Choose a limit from ${low} to ${high}.`} Lowering it deletes no emoji: the saved ones stay, and new ones are added only while the total is below the limit.</div>
      <form noValidate onSubmit={(e) => { e.preventDefault(); void saveLimit(low, high, (limit ?? String(max)).trim()); }}>
        <input className="tx" type="number" inputMode="numeric" aria-label="Emoji limit" min={low} {...(high === null ? {} : { max: high })} step={1} value={limit ?? String(max)} onChange={(e) => setLimit(e.target.value)} />
        <button type="submit" className="btn" disabled={busy !== null}><Busy on={busy === "limit"} text="Saving…">Save limit</Busy></button>
      </form>
    </div> : null}
    {role === "admin" && missing !== null && (missing > 0 || fetched) ? <div className="card" data-testid="emoji-pictures">
      <h3><Ic n="smile" /> Emoji pictures</h3>
      {missing > 0 ? <>
        <div className="note" style={{ marginBottom: 8 }}><b>{missing} of {total}</b> saved emojis have no picture, so they show as a normal emoji here. In Telegram they are still premium.</div>
        <button type="button" className="btn" disabled={busy !== null} onClick={() => void fetchPictures()}><Busy on={busy === "pictures"} text="Fetching pictures…">Fetch missing pictures</Busy></button>
      </> : <div className="note"><b>Every saved emoji has its picture.</b></div>}
      {fetched ? <div className="note" role="status" style={{ marginTop: 10 }}>
        {fetched.fixed === 1 ? "1 picture fetched." : `${fetched.fixed} pictures fetched.`}
        {fetched.failed ? <div style={{ color: "var(--bad)" }}>{fetched.failed} could not be fetched{fetched.problems ? " this time" : ": Telegram was busy"}. Press the button again in a minute.</div> : null}
        {fetched.none ? <div>{fetched.none} have no still picture in Telegram, so they keep showing as a normal emoji here.</div> : null}
        {problems.length ? <ul aria-label="Emojis without a picture" style={{ listStyle: "none", margin: "8px 0 0", padding: 0, maxHeight: 260, overflowY: "auto", overflowWrap: "anywhere" }}>
          {problems.map((p) => <li key={p.n} style={{ borderTop: "1px solid var(--line)", padding: "6px 0" }}>
            <span aria-hidden="true">{p.fallback}</span> <b>#{p.n}</b>{p.again ? <b style={{ color: "var(--bad)" }}> · Try again</b> : null}
            <div>{p.why}</div>
          </li>)}
        </ul> : null}
        {unnamed ? <div style={{ marginTop: 6 }}>{unnamed} more without a picture are not listed here.</div> : null}
      </div> : null}
    </div> : null}
    <EmojiDesign />
    <AlertDesign />
    <button type="button" className="ib" aria-expanded={open} style={{ marginBottom: 10 }} onClick={() => setOpen(!open)}>{open ? "Hide saved emojis" : "Show saved emojis"}</button>
    {open ? <EmojisCard base={BASE} adminOnly {...(role === "admin" ? { removal } : {})} /> : null}
    <SaveSwitches switches={marks} />
  </>;
}

// Owner's rule (2026-12-30): a normal emoji shows as a premium one in the bots only where the main admin chose which saved
// premium emoji stands for it; nothing is picked by itself (server/src/bot/auto-emojis.js, table emoji_choices).
import { useState } from "react";
import { Ic } from "@/components/icon";
import { EmojiGrid, EmojiTile, useBotEmojis } from "@/components/hosting/bot-emojis";
import { useShopAction } from "@/components/hosting/shared";
import type { BotEmoji } from "@/lib/bot-design";
import { Modal, useAdmin, useAdminQuery } from "./core";

const BASE = "/hosted-bots/default-design";
/** What the server knows (`emojiChoices`): each chosen normal emoji with its premium one's number, and the normal emojis the alerts use. */
type Choices = { choices: { normal: string; n: number }[]; suggested: string[]; batch?: boolean };
/** A choice made on the screen and not saved yet; `n` null puts the normal emoji back. */
type Change = { normal: string; n: number | null };
/** One emoji as it is compared: without its invisible "picture" mark (`emojiKey` on the server). */
export const emojiKey = (emoji: string): string => emoji.replace(/\uFE0F/g, "");

/** The saved premium emojis to choose from; the ones Telegram made for this normal emoji come first. */
function ChooseModal({ normal, picked, onPick }: { normal: string; picked: number | undefined; onPick: (emoji: BotEmoji) => void }) {
  const { closeModal } = useAdmin();
  const { emojis, data, error } = useBotEmojis(BASE);
  const same = emojis.filter((e) => emojiKey(e.fallback) === emojiKey(normal));
  const sorted = [...same, ...emojis.filter((e) => !same.includes(e))];
  return <Modal title={`Premium emoji for ${normal}`}>
    {!data ? <div className="note">{error ? "The saved emojis could not be read. Close this and try again." : "Loading saved emojis…"}</div>
      : emojis.length ? <>
        <div className="note" style={{ marginBottom: 8 }}>Tap the premium emoji that should be shown wherever a bot writes {normal}.{same.length ? ` The first ${same.length} ${same.length === 1 ? "was" : "were"} made for this emoji.` : ""}</div>
        <EmojiGrid emojis={sorted} picked={picked} label={`Premium emojis for ${normal}`} onPick={(e) => { onPick(e); closeModal(); }} />
      </> : <div className="note"><b>No emoji saved yet.</b> Load an emoji pack first.</div>}
  </Modal>;
}

/** Admin → Telegram bots → Emoji design: for each normal emoji, the premium emoji every bot shows instead. Hidden on a server without this feature. */
export function EmojiDesign() {
  const { call, toast, role, openModal } = useAdmin();
  const { act, busy } = useShopAction();
  const q = useAdminQuery<Choices>(`${BASE}/ctl/emojis/choices`);
  const [extra, setExtra] = useState("");
  // Owner's rule (2026-12-30): choosing only changes the screen; "Save changes" sends every choice to the server in one go.
  const [draft, setDraft] = useState<Map<string, Change>>(new Map());
  // The list of emojis carries their pictures; it is read only once something is chosen, so the page opens fast.
  const chosen = Array.isArray(q.data?.choices) ? q.data.choices : null;
  const { emojis } = useBotEmojis(BASE, Boolean(chosen?.length || draft.size));
  if (!chosen || !q.data) return null;
  const main = role === "admin";
  const saved = new Map(chosen.map((c) => [emojiKey(c.normal), c]));
  const rows = [...new Map([...(q.data.suggested ?? []), ...chosen.map((c) => c.normal), ...[...draft.values()].map((c) => c.normal)].map((e) => [emojiKey(e), e])).values()];
  /** The premium emoji's number a normal emoji shows on the screen now: the unsaved choice first, then the saved one. */
  const now = (normal: string): number | null => { const key = emojiKey(normal); return draft.has(key) ? draft.get(key)?.n ?? null : saved.get(key)?.n ?? null; };
  const count = rows.filter((normal) => now(normal) !== null).length;
  function set(normal: string, n: number | null) {
    const key = emojiKey(normal);
    setDraft((old) => {
      const next = new Map(old);
      // A choice that is the same as the saved one is not a change.
      if ((saved.get(key)?.n ?? null) === n) next.delete(key); else next.set(key, { normal, n });
      return next;
    });
  }
  const choose = (normal: string) => openModal(<ChooseModal normal={normal} picked={now(normal) ?? undefined} onPick={(e) => set(normal, e.n)} />);
  async function save() {
    const changes = [...draft.values()];
    // A server from before "Save changes" takes one choice at a time.
    const send = q.data?.batch ? () => call("POST", `${BASE}/ctl/emojis/choices`, { body: { changes } })
      : async () => { for (const change of changes) await call("POST", `${BASE}/ctl/emojis/choices`, { body: change }); };
    if (await act("emoji choices", send, `${changes.length} ${changes.length === 1 ? "change" : "changes"} saved`)) setDraft(new Map());
  }
  function add() {
    const normal = extra.trim();
    if (!normal) return toast("Type one normal emoji first", "bad");
    setExtra("");
    choose(normal);
  }
  return <div className="card" data-testid="emoji-design">
    <h3><Ic n="smile" /> Emoji design</h3>
    <div className="note" style={{ marginBottom: 8 }}>Choose which premium emoji every bot shows in place of a normal emoji, in alerts, messages and button names. <b>Nothing is chosen by itself:</b> an emoji with no choice stays normal. A bot whose maker has no Telegram Premium shows the normal emoji, and the rest of the message looks the same.</div>
    <div className="note" style={{ marginBottom: 8 }}><b>{count} chosen.</b> The emojis below are the ones the admin alerts use{count ? ", and the ones you chose" : ""}.{main ? <> Your choices are kept on this screen until you tap <b>Save changes</b>.</> : null}</div>
    <ul aria-label="Emoji design" style={{ listStyle: "none", margin: 0, padding: 0 }}>{rows.map((normal) => {
      const n = now(normal);
      const emoji = n === null ? undefined : emojis.find((e) => e.n === n);
      return <li key={emojiKey(normal)} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", alignItems: "center", gap: 8, borderTop: "1px solid var(--line)", padding: "6px 0" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0, flexWrap: "wrap" }}>
          <span style={{ fontSize: 22, lineHeight: 1 }}>{normal}</span><span aria-hidden="true">→</span>
          {n !== null ? <>{emoji ? <EmojiTile emoji={emoji} size={26} /> : null}<b>Premium #{n}</b></> : <span className="note">Normal</span>}
          {draft.has(emojiKey(normal)) ? <span className="note">Not saved yet</span> : null}
        </span>
        {main ? <span style={{ display: "inline-flex", gap: 6 }}>
          <button type="button" className="ib" style={{ height: 32, padding: "0 12px" }} aria-label={`${n !== null ? "Change" : "Choose"} premium emoji for ${normal}`} disabled={busy !== null} onClick={() => choose(normal)}>{n !== null ? "Change" : "Choose"}</button>
          {n !== null ? <button type="button" className="ib r" style={{ height: 32, padding: "0 12px" }} aria-label={`Show ${normal} as normal`} disabled={busy !== null} onClick={() => set(normal, null)}>Normal</button> : null}
        </span> : null}
      </li>; })}</ul>
    {main ? <form style={{ marginTop: 10 }} onSubmit={(e) => { e.preventDefault(); add(); }}>
      <div className="note" style={{ marginBottom: 6 }}>Another emoji a bot uses (in its design, a product name, a message): type it here and choose its premium one.</div>
      <input className="tx" type="text" aria-label="Another normal emoji" placeholder="One emoji, for example 🔥" maxLength={32} autoComplete="off" value={extra} onChange={(e) => setExtra(e.target.value)} />
      <button type="submit" className="btn" disabled={busy !== null}>Choose its premium emoji</button>
    </form> : <div className="note" style={{ marginTop: 8 }}>Only the main admin can change these.</div>}
    {main && draft.size ? <div style={{ marginTop: 10 }}>
      <div className="note" style={{ marginBottom: 6 }}><b>{draft.size} {draft.size === 1 ? "change is" : "changes are"} not saved yet.</b> The bots keep the old emojis until you save.</div>
      <button type="button" className="btn" disabled={busy !== null} onClick={() => void save()}>{busy ? "Saving…" : "Save changes"}</button>
      <button type="button" className="ib" style={{ height: 32, padding: "0 12px", marginTop: 6 }} disabled={busy !== null} onClick={() => setDraft(new Map())}>Discard changes</button>
    </div> : null}
  </div>;
}

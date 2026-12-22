import { useState } from "react";
import { useAdmin, useAdminQuery } from "@/components/admin/core";
import { officialUsedText, type OfficialPreset, type OfficialUsed } from "@/lib/admin-presets";
import { presetName, shareCode } from "@/lib/price-presets";
import { em } from "./emoji";
import { Busy, useShopAction } from "./shared";

type BotPreset = { id: string; name: string; plans: number; share_code?: string | null };
/** `official` are the main admin's Public / Official presets, the same in every bot; an older server sends none. */
type Presets = { max: number; presets: BotPreset[]; official?: OfficialPreset[] };
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Manage My Shop → Products → Price presets: the bot's user and reseller prices saved under a name and put back in one tap.
 * `unsaved` is true while prices are typed but not saved (a preset keeps saved prices only); `onUsed` clears those typed prices
 * after a preset was used. An older server has no presets and the card stays away.
 */
export function PricePresets({ base, unsaved, onUsed }: { base: string; unsaved: boolean; onUsed: () => void }) {
  const { call, toast } = useAdmin();
  const { act, busy } = useShopAction();
  const q = useAdminQuery<Presets>(`${base}/ctl/presets`);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  if (!q.data) return null;
  const presets = q.data.presets;
  const official = q.data.official ?? [];
  async function save() {
    const checked = presetName(name);
    if (!checked.ok) return toast(checked.error, "bad");
    if (unsaved) return toast("You typed prices that are not saved yet. Press Save prices first, then save the preset.", "bad");
    const same = presets.find((p) => p.name.toLowerCase() === checked.name.toLowerCase());
    if (same && !window.confirm(`Replace the preset "${same.name}" with the prices your bot has now?`)) return;
    let saved = { plans: 0 };
    if (!(await act("save", async () => { saved = await call<typeof saved>("POST", `${base}/ctl/presets`, { body: { name: checked.name } }); }))) return;
    toast(`Preset "${checked.name}" saved with ${count(saved.plans, "plan price")}`, "ok");
    setName("");
  }
  async function use(preset: BotPreset) {
    if (!window.confirm(`Use "${preset.name}"? The user and reseller prices of its ${count(preset.plans, "plan")} are set in your bot now. The prices those plans have at the moment are replaced.`)) return;
    let done = { set: 0, missing: 0 };
    if (!(await act(`use-${preset.id}`, async () => { done = await call<typeof done>("POST", `${base}/ctl/presets/${preset.id}/apply`, { body: {} }); }))) return;
    onUsed();
    toast(`${count(done.set, "price")} set from "${preset.name}"${done.missing ? ` · ${count(done.missing, "plan")} no longer in your shop, skipped` : ""}`, "ok");
  }
  // An official preset is the main admin's: Use sets its prices here, never below what this bot owner pays.
  async function applyOfficial(preset: OfficialPreset) {
    if (!window.confirm(`Use the official preset "${preset.name}"? The user and reseller prices of its ${count(preset.plans, "plan")} are set in your bot now. The prices those plans have at the moment are replaced. A price is never set below your cost.`)) return;
    let done: OfficialUsed = { set: 0, missing: 0, raised: 0 };
    if (!(await act(`official-${preset.id}`, async () => { done = await call<OfficialUsed>("POST", `${base}/ctl/presets/official/${preset.id}/apply`, { body: {} }); }))) return;
    onUsed();
    toast(officialUsedText(preset.name, done), "ok");
  }
  // Every preset has a code: pasted under "Add preset from code" in any bot, it adds a copy of the preset there.
  async function addShared() {
    const checked = shareCode(code, "bot");
    if (!checked.ok) return toast(checked.error, "bad");
    let made = { name: "", plans: 0 };
    if (!(await act("add", async () => { made = await call<typeof made>("POST", `${base}/ctl/presets/import`, { body: { code: checked.code } }); }))) return;
    toast(`Preset "${made.name}" added with ${count(made.plans, "plan price")}. Press Use to set them.`, "ok");
    setCode("");
  }
  const copyCode = (text: string) => void navigator.clipboard?.writeText(text).then(() => toast("Code copied", "ok"), () => toast("Could not copy. Select the code and copy it.", "bad"));
  return <div className="card" data-testid="price-presets" style={{ marginBottom: 12 }}><h3>{em("🏷")} Price presets</h3>
    <div className="note" style={{ marginBottom: 8 }}>Save the User and Reseller prices your bot has now under a name, and put them back later in one tap (for example normal rates and sale rates).</div>
    {official.length ? <div data-testid="official-presets" style={{ marginBottom: 10 }}>
      {official.map((p) => <div key={p.id} style={{ borderTop: "1px solid rgba(255,255,255,.08)", padding: "8px 0" }}>
        <div style={{ minWidth: 0 }}><b style={{ fontSize: 13, overflowWrap: "anywhere" }}>{p.name}</b> <span className="tag g">OFFICIAL PRESET</span><span className="note"> · {p.plans ? `${count(p.plans, "plan")} in your bot` : "none of its plans are in your bot"}</span></div>
        <div className="row" style={{ marginTop: 6, gap: 6 }}>
          <button className="ib g" style={{ height: 36 }} aria-label={`Use official preset ${p.name}`} disabled={busy !== null || !p.plans} onClick={() => void applyOfficial(p)}><Busy on={busy === `official-${p.id}`}>Use</Busy></button>
        </div></div>)}
      <div className="note" style={{ marginTop: 4 }}>Official presets are made by the shop admin. Use sets their prices in your bot; a price never goes below your cost.</div>
    </div> : null}
    {presets.length ? presets.map((p) => <div key={p.id} style={{ borderTop: "1px solid rgba(255,255,255,.08)", padding: "8px 0" }}>
      <div style={{ minWidth: 0 }}><b style={{ fontSize: 13, overflowWrap: "anywhere" }}>{p.name}</b><span className="note"> · {count(p.plans, "plan")}</span></div>
      <div className="row" style={{ marginTop: 6, gap: 6 }}>
        <button className="ib g" style={{ height: 36 }} aria-label={`Use preset ${p.name}`} disabled={busy !== null} onClick={() => void use(p)}><Busy on={busy === `use-${p.id}`}>Use</Busy></button>
        <button className="ib r" style={{ height: 36 }} aria-label={`Delete preset ${p.name}`} disabled={busy !== null} onClick={() => { if (window.confirm(`Delete the preset "${p.name}"? Your bot's prices stay as they are.`)) void act(`del-${p.id}`, () => call("DELETE", `${base}/ctl/presets/${p.id}`), "Preset deleted"); }}><Busy on={busy === `del-${p.id}`}>Delete</Busy></button>
        {p.share_code ? <button className="ib" style={{ height: 36 }} aria-label={`Copy code of ${p.name}`} onClick={() => copyCode(p.share_code ?? "")}>Copy code</button> : null}
      </div>
      {p.share_code ? <div className="note" data-testid={`code-${p.id}`} style={{ marginTop: 6 }}>Code: <b style={{ userSelect: "all", overflowWrap: "anywhere" }}>{p.share_code}</b></div> : null}
      </div>) : <div className="note" style={{ marginBottom: 8 }}>No presets saved yet.</div>}
    <div className="row" style={{ marginTop: 8, gap: 6 }}>
      <input className="tx" style={{ height: 40 }} placeholder="Preset name, like Normal rates" aria-label="Preset name" maxLength={40} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      <button className="ib g" style={{ flex: "none", height: 40, padding: "0 12px" }} disabled={busy !== null || presets.length >= q.data.max && !presets.some((p) => p.name.toLowerCase() === name.trim().toLowerCase())} onClick={() => void save()}><Busy on={busy === "save"}>Save current prices</Busy></button></div>
    <div className="note" style={{ margin: "12px 0 6px" }}>Every preset has its own code. Copy it and paste it here in any bot to get that preset. Your prices change only when you press Use.</div>
    <div className="row" style={{ gap: 6 }}>
      <input className="tx" style={{ height: 40 }} placeholder="Paste a preset code, like BP-ABCDE23456" aria-label="Preset code" maxLength={40} autoComplete="off" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value)} />
      <button className="ib g" style={{ flex: "none", height: 40, padding: "0 12px" }} disabled={busy !== null || presets.length >= q.data.max} onClick={() => void addShared()}><Busy on={busy === "add"}>Add preset</Busy></button></div>
    {presets.length >= q.data.max ? <div className="note" style={{ marginTop: 6 }}>You have {q.data.max} presets, the most you can keep. Delete one to save a new name.</div> : null}
  </div>;
}

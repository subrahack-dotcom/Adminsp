import { useMemo, useState } from "react";
import { presetName } from "@/lib/price-presets";
import {
  ADMIN_PRESET_KINDS, KIND_INFO, belowCost, editorRows, fillFromSaved, fillFromShop, isShopTier, presetPlansText, presetRows, tierUsedText,
  type AdminPreset, type AdminPresetKind, type AdminPresets, type SavedRow, type ShopPlan, type TierUsed, type Typed,
} from "@/lib/admin-presets";
import { ApiError, Ei, ListState, Modal, SaveSwitches, Toggle, sendTogether, useAction, useAdmin, useAdminQuery, useSwitches } from "./core";
import { Confirm } from "./users";

const BASE = "/presets";
const matches = (row: { product: string; label: string }, search: string) => {
  const text = `${row.product} ${row.label}`.toLowerCase();
  return search.toLowerCase().split(/\s+/).filter(Boolean).every((word) => text.includes(word));
};

/**
 * The pop-up that builds or changes one preset: a name and a price box per plan (two for a bot preset: user and reseller).
 * A new preset starts from the shop's own prices of its kind; saving under a name that exists replaces that preset.
 */
function PresetEditor({ kind, preset, plans, saved, taken }: { kind: AdminPresetKind; preset: AdminPreset | null; plans: ShopPlan[]; saved: SavedRow[]; taken: string[] }) {
  const { call, toast, closeModal } = useAdmin();
  const { run, busy } = useAction();
  const info = KIND_INFO[kind];
  const rows = useMemo(() => editorRows(plans, saved), [plans, saved]);
  const [name, setName] = useState(preset?.name ?? "");
  const [typed, setTyped] = useState<Typed>(() => (preset ? fillFromSaved(saved) : fillFromShop(plans, kind)));
  const [search, setSearch] = useState("");
  const set = (key: string, field: "price" | "reseller", value: string) =>
    setTyped((now) => ({ ...now, [key]: { price: now[key]?.price ?? "", reseller: now[key]?.reseller ?? "", [field]: value } }));
  const low = isShopTier(kind) ? belowCost(rows, typed) : 0;
  async function save() {
    const checked = presetName(name);
    if (!checked.ok) return toast(checked.error, "bad");
    const prices = presetRows(rows, typed, kind);
    if (typeof prices === "string") return toast(prices, "bad");
    const other = taken.find((n) => n.toLowerCase() === checked.name.toLowerCase() && n.toLowerCase() !== preset?.name.toLowerCase());
    if (other && !window.confirm(`Replace the preset "${other}" with these prices?`)) return;
    const done = await run(() => call<{ plans: number }>("POST", BASE, { body: { kind, name: checked.name, prices, ...(preset ? { id: preset.id } : {}) } }));
    if (!done) return;
    toast(`Preset "${checked.name}" saved with ${done.plans} plan${done.plans === 1 ? "" : "s"}`, "ok");
    closeModal();
  }
  const visible = rows.filter((row) => matches(row, search));
  return <Modal title={preset ? `Edit ${preset.name}` : `New ${info.tab} preset`}>
    <label className="lbl" htmlFor="ap-name">PRESET NAME</label>
    <input id="ap-name" className="tx" placeholder="Like Normal rates" maxLength={40} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
    <div className="row" style={{ gap: 6, margin: "10px 0 6px" }}>
      <input className="tx" style={{ height: 40 }} placeholder="Search product or plan" aria-label="Search plans" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
      {kind !== "sub" ? <button className="ib" style={{ flex: "none", height: 40, padding: "0 10px" }} onClick={() => setTyped(fillFromShop(plans, kind))}>Shop prices</button> : null}
      <button className="ib" style={{ flex: "none", height: 40, padding: "0 10px" }} onClick={() => setTyped({})}>Clear</button>
    </div>
    <div className="note" style={{ marginBottom: 6 }}>{kind === "bot" ? "Prices in ₹: user price, then reseller price." : `Prices in ${info.sign}.`} An empty box leaves that plan out of the preset.</div>
    {rows.length ? null : <div className="note">Your shop has no plans yet. Add or load a product first.</div>}
    <div data-testid="preset-rows">
      {visible.map((row) => <div key={row.key} style={{ borderTop: "1px solid rgba(255,255,255,.08)", padding: "8px 0" }}>
        <div style={{ fontSize: 13, overflowWrap: "anywhere" }}><b>{row.product}</b> · {row.label}{row.inShop ? null : <> <span className="tag p">NOT IN SHOP NOW</span></>}
          {row.cost_cents !== null && isShopTier(kind) ? <span className="note"> · cost ${(row.cost_cents / 100).toFixed(2)}</span> : null}</div>
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <input className="tx" style={{ height: 40 }} inputMode="decimal" autoComplete="off" placeholder={kind === "bot" ? "User ₹" : `Price ${info.sign}`} aria-label={`${kind === "bot" ? "User price" : "Price"} of ${row.product} ${row.label}`} value={typed[row.key]?.price ?? ""} onChange={(e) => set(row.key, "price", e.target.value)} />
          {kind === "bot" ? <input className="tx" style={{ height: 40 }} inputMode="decimal" autoComplete="off" placeholder="Reseller ₹" aria-label={`Reseller price of ${row.product} ${row.label}`} value={typed[row.key]?.reseller ?? ""} onChange={(e) => set(row.key, "reseller", e.target.value)} /> : null}
        </div>
      </div>)}
    </div>
    {low ? <div className="srcout bad" style={{ marginTop: 8 }}>{low} price{low === 1 ? " is" : "s are"} below the original cost. Use skips {low === 1 ? "that plan" : "those plans"}: the shop never sells below cost.</div> : null}
    <div className="row" style={{ position: "sticky", bottom: 0, marginTop: 10, padding: "8px 0", background: "var(--card)" }}>
      <button className="btn ghost sm" onClick={closeModal}>Cancel</button>
      <button className="btn sm" style={{ flex: 1 }} disabled={busy} onClick={() => void save()}>{busy ? "SAVING…" : "SAVE PRESET"}</button>
    </div>
  </Modal>;
}

/**
 * Admin → Presets (main admin only): Bot, Sub-seller, User, Reseller and Pro Reseller presets, built by hand.
 * A server without this feature answers 404: the page then only says a redeploy is needed.
 */
export function AdminPresetsPage() {
  const { call, toast, openModal, go, role } = useAdmin();
  const { run, busy } = useAction();
  const [kind, setKind] = useState<AdminPresetKind>("bot");
  const list = useAdminQuery<AdminPresets>(BASE, undefined, role === "admin");
  const plans = useAdminQuery<{ plans: ShopPlan[] }>(`${BASE}/plans`, undefined, role === "admin");
  const [opening, setOpening] = useState("");
  // Owner's rule: a switch changes on screen at once and is sent only on Save.
  const switches = useSwitches((changes) => sendTogether(changes.map(([id, on]) => () => call("PATCH", `${BASE}/${id}`, { body: { official: on } }))), "Saved. Bot owners see the official presets under Price presets in their bot.");
  const info = KIND_INFO[kind];
  const head = <><button className="back" onClick={() => go("a-home")}>‹ Control Center</button><div className="page-t"><Ei n="price" /> Presets</div></>;
  if (role !== "admin") return <>{head}<div className="card"><div className="note">Only the main admin can use presets.</div></div></>;
  if (list.error instanceof ApiError && list.error.status === 404) {
    return <>{head}<div className="card" data-testid="presets-old-server"><div className="srcout bad">Your Railway server doesn't have this feature yet. Redeploy it on Railway, then refresh this page.</div></div></>;
  }
  const all = list.data?.presets ?? [];
  const mine = all.filter((p) => p.kind === kind);
  const max = list.data?.max ?? 0;
  const edit = async (preset: AdminPreset | null) => {
    if (!plans.data) return toast("The plans are still loading. Try again in a moment.", "bad");
    let saved: SavedRow[] = [];
    if (preset) {
      setOpening(preset.id);
      try { saved = (await call<{ prices: SavedRow[] }>("GET", `${BASE}/${preset.id}`)).prices; }
      catch (error) { setOpening(""); return toast(error instanceof Error ? error.message : "Could not open the preset", "bad"); }
      setOpening("");
    }
    openModal(<PresetEditor kind={kind} preset={preset} plans={plans.data.plans} saved={saved} taken={mine.map((p) => p.name)} />);
  };
  const use = (preset: AdminPreset) => openModal(<Confirm title={`Use ${info.tab} preset`} yes="Use preset"
    text={<>Set the <b>{info.tab}</b> price of <b>{preset.live} plan{preset.live === 1 ? "" : "s"}</b> in your shop from <b>{preset.name}</b>? The {info.tab} prices those plans have now are replaced. Custom user prices and past orders stay.</>}
    onYes={async () => { const done = await run(() => call<TierUsed>("POST", `${BASE}/${preset.id}/apply`, { body: {} })); if (done) toast(tierUsedText(preset.name, done), "ok"); }} />);
  const remove = (preset: AdminPreset) => openModal(<Confirm title="Delete preset" yes="Delete" danger
    text={<>Delete the {info.tab} preset <b>{preset.name}</b>?{preset.official ? " Bot owners will no longer see it as an official preset." : ""} Prices already set from it stay as they are.</>}
    onYes={() => run(() => call("DELETE", `${BASE}/${preset.id}`), "Preset deleted")} />);
  const copy = (text: string) => void navigator.clipboard?.writeText(text).then(() => toast("Code copied", "ok"), () => toast("Could not copy. Select the code and copy it.", "bad"));
  return <>
    {head}
    <div className="seg" role="tablist" aria-label="Preset type" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(96px, 1fr))", gap: 6, marginBottom: 12 }}>
      {ADMIN_PRESET_KINDS.map((k) => <button key={k} role="tab" aria-selected={k === kind} className={k === kind ? "on" : ""} style={{ padding: "10px 4px", fontSize: 12 }} onClick={() => setKind(k)}>
        {KIND_INFO[k].tab}<small>{all.filter((p) => p.kind === k).length}</small></button>)}
    </div>
    <div className="card" data-testid={`presets-${kind}`}>
      <h3><Ei n="price" /> {info.title}</h3>
      <div className="note" style={{ marginBottom: 8 }}>{info.note}</div>
      <ListState query={list} empty={false} emptyTitle="" />
      {list.data && !mine.length ? <div className="note" style={{ marginBottom: 8 }}>No {info.tab} presets yet.</div> : null}
      {mine.map((p) => <div key={p.id} data-testid={`preset-${p.id}`} style={{ borderTop: "1px solid rgba(255,255,255,.08)", padding: "10px 0" }}>
        <div style={{ minWidth: 0 }}><b style={{ fontSize: 13, overflowWrap: "anywhere" }}>{p.name}</b>{p.official ? <> <span className="tag g">OFFICIAL</span></> : null}<div className="note">{presetPlansText(p)}</div></div>
        {kind === "bot" ? <div className="row" style={{ marginTop: 8, alignItems: "center", gap: 8 }}>
          <div className="note" style={{ flex: 1, margin: 0 }}><b>Public / Official</b><br />Every bot owner sees it and can use it</div>
          <Toggle {...switches.bind(p.id, p.official)} label={`Public / Official for ${p.name}`} /></div> : null}
        <div className="acts" style={{ marginTop: 8 }}>
          {isShopTier(kind) ? <button className="ib g" aria-label={`Use preset ${p.name}`} disabled={busy || !p.live} onClick={() => use(p)}>Use</button> : null}
          <button className="ib" aria-label={`Edit preset ${p.name}`} disabled={busy || opening !== ""} onClick={() => void edit(p)}><Ei n="edit" /> {opening === p.id ? "Opening…" : "Edit"}</button>
          {p.share_code ? <button className="ib" aria-label={`Copy code of ${p.name}`} onClick={() => copy(p.share_code ?? "")}>Copy code</button> : null}
          <button className="ib r" aria-label={`Delete preset ${p.name}`} disabled={busy} onClick={() => remove(p)}><Ei n="trash" /> Delete</button>
        </div>
        {p.share_code ? <div className="note" data-testid={`code-${p.id}`} style={{ marginTop: 6 }}>Code: <b style={{ userSelect: "all", overflowWrap: "anywhere" }}>{p.share_code}</b></div> : null}
      </div>)}
      {list.data ? <button className="btn sm" style={{ marginTop: 10 }} disabled={busy || mine.length >= max || !plans.data} onClick={() => void edit(null)}><Ei n="plus" /> NEW {info.tab.toUpperCase()} PRESET</button> : null}
      <SaveSwitches switches={switches} page />
      {list.data && mine.length >= max ? <div className="note" style={{ marginTop: 6 }}>You have {max} {info.tab} presets, the most you can keep. Delete one to make a new one.</div> : null}
    </div>
  </>;
}

import { useState } from "react";
import { presetName } from "@/lib/price-presets";
import { presetPlansText, presetUsedText, type MasterPreset, type MasterPresets, type PresetUsed } from "@/lib/master-presets";
import { ApiError, Ei, useAdmin, useAdminQuery } from "./core";
import { Confirm } from "./users";

/**
 * Admin → Products → Master price presets: the User, Reseller, Pro Reseller and default bot prices of every plan under one
 * name, put back in one tap. The preset used last carries the ACTIVE PRESET tag; a supplier Load keeps its prices.
 * A server without this feature answers 404: the card then only says a redeploy is needed.
 */
export function MasterPresetsCard() {
  const { call, toast, openModal, role } = useAdmin();
  const q = useAdminQuery<MasterPresets>("/price-presets", undefined, role === "admin");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState("");
  if (role !== "admin") return null;
  async function act(key: string, work: () => Promise<string>) {
    setBusy(key);
    try { toast(await work(), "ok"); } catch (error) { toast(error instanceof Error ? error.message : "Failed", "bad"); }
    await q.refetch();
    setBusy("");
  }
  if (!q.data) {
    const old = q.error instanceof ApiError && q.error.status === 404;
    return old ? <div className="card" data-testid="master-presets" style={{ marginBottom: 12 }}><h3><Ei n="price" /> Master price presets</h3>
      <div className="srcout bad">Your Railway server doesn't have this feature yet. Redeploy it on Railway, then refresh this page.</div></div> : null;
  }
  const { presets, active, max } = q.data;
  const same = presets.find((p) => p.name.toLowerCase() === name.trim().toLowerCase());
  function save() {
    const checked = presetName(name);
    if (!checked.ok) return toast(checked.error, "bad");
    const send = () => act("save", async () => {
      const saved = await call<{ plans: number }>("POST", "/price-presets", { body: { name: checked.name } });
      setName("");
      return `Master preset "${checked.name}" saved with ${saved.plans} plan${saved.plans === 1 ? "" : "s"}`;
    });
    if (!same) return void send();
    openModal(<Confirm title="Replace master preset" yes="Replace" text={<>Replace <b>{same.name}</b> with the prices your shop has now?</>} onYes={send} />);
  }
  const use = (preset: MasterPreset) => openModal(<Confirm title="Use master preset" yes="Use preset"
    text={<>Set the User, Reseller, Pro Reseller and default bot prices of <b>{preset.live} plan{preset.live === 1 ? "" : "s"}</b> from <b>{preset.name}</b>? The prices those plans have now are replaced. Custom user prices and past orders stay.</>}
    onYes={() => act(`use-${preset.id}`, async () => presetUsedText(preset.name, await call<PresetUsed>("POST", `/price-presets/${preset.id}/apply`, { body: {} })))} />);
  const remove = (preset: MasterPreset) => openModal(<Confirm title="Delete master preset" yes="Delete" danger
    text={<>Delete the master preset <b>{preset.name}</b>? Your shop's prices stay as they are.</>}
    onYes={() => act(`del-${preset.id}`, async () => { await call("DELETE", `/price-presets/${preset.id}`); return "Master preset deleted"; })} />);
  return <div className="card" data-testid="master-presets" style={{ marginBottom: 12 }}>
    <div className="h2"><h3><Ei n="price" /> Master price presets</h3>
      {active ? <span className="tag g" data-testid="active-preset">ACTIVE PRESET · {active.name}</span> : <span className="tag p" data-testid="active-preset">NO ACTIVE PRESET</span>}</div>
    <div className="note" style={{ marginBottom: 8 }}>One preset keeps all four prices of every plan together: <b>User</b>, 👑 <b>Reseller</b>, ⭐ <b>Pro Reseller</b> and the <b>Default Bot</b> prices. Presets are kept by product and plan name, so deleting a product or loading it again never loses them. The active preset puts its prices back after every Load. Applying margins ends it.</div>
    {presets.length ? presets.map((p) => <div key={p.id} style={{ borderTop: "1px solid rgba(255,255,255,.08)", padding: "8px 0" }}>
      <div style={{ minWidth: 0 }}><b style={{ fontSize: 13, overflowWrap: "anywhere" }}>{p.name}</b>{active?.id === p.id ? <> <span className="tag g">ACTIVE</span></> : null}<div className="note">{presetPlansText(p)}</div></div>
      <div className="acts" style={{ marginTop: 6 }}>
        <button className="ib g" aria-label={`Use master preset ${p.name}`} disabled={!!busy || !p.live} onClick={() => use(p)}>{busy === `use-${p.id}` ? "Setting…" : "Use"}</button>
        <button className="ib r" aria-label={`Delete master preset ${p.name}`} disabled={!!busy} onClick={() => remove(p)}><Ei n="trash" /> Delete</button>
      </div></div>) : <div className="note" style={{ marginBottom: 8 }}>No master presets saved yet.</div>}
    <div className="row" style={{ marginTop: 8, gap: 6 }}>
      <input className="tx" placeholder="Preset name, like Normal rates" aria-label="Master preset name" maxLength={40} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      <button className="ib g" style={{ flex: "none", height: 44, padding: "0 12px" }} disabled={!!busy || (presets.length >= max && !same)} onClick={save}>{busy === "save" ? "Saving…" : "Save current prices"}</button></div>
    {active ? <button className="btn ghost sm" style={{ marginTop: 10 }} disabled={!!busy} onClick={() => void act("off", async () => { await call("POST", "/price-presets/deactivate", { body: {} }); return "No preset is active now. Prices stay as they are."; })}>Stop using {active.name}</button> : null}
    {presets.length >= max ? <div className="note" style={{ marginTop: 6 }}>You have {max} master presets, the most you can keep. Delete one to save a new name.</div> : null}
  </div>;
}

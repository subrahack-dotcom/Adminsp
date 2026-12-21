import { useEffect, useState } from "react";
import { ROLES, clearMarginsBody, marginDraft, marginText, readMarginDraft, saveMarginAndApply, type Margin, type MarginDraft, type RoleId } from "@/lib/source-margins";
import { Modal, Pager, money, useAdmin, useAdminQuery, type Paged } from "./core";
import { Confirm } from "./users";

// Margin boxes and lists shared by the Parent Admin Shop and Bantibhaiya Shop cards on the Sources page.
/** A plan's prices on one line: user price, then 👑 reseller and ⭐ pro reseller when they are set. */
export const tierPrices = (plan: { price_cents: string; reseller_price_cents?: string | null; pro_price_cents?: string | null }) =>
  `${money(plan.price_cents)}${plan.reseller_price_cents != null ? ` · 👑${money(plan.reseller_price_cents)}` : ""}${plan.pro_price_cents != null ? ` · ⭐${money(plan.pro_price_cents)}` : ""}`;

/** The supplier's original cost of a plan, drawn the same everywhere so it is never mistaken for a selling price. */
export function OriginalCost({ cents }: { cents: string | number | null | undefined }) {
  return <b data-testid="original-cost" style={{ color: "#fcd34d", whiteSpace: "nowrap" }}>ORIGINAL {cents == null ? "not loaded yet" : money(cents)}</b>;
}

/** Margin boxes for the three roles; with tiers off (older server) only the user row shows. */
export function TierFields({ draft, onChange, tiers = true }: { draft: MarginDraft; onChange: (next: MarginDraft) => void; tiers?: boolean }) {
  const set = (role: RoleId, patch: Partial<{ pct: string; fixed: string }>) => onChange({ ...draft, [role]: { ...draft[role], ...patch } });
  return <>{ROLES.filter(role => tiers || role.id === "user").map(role => {
    const name = role.id === "user" ? "" : `${role.name} `;
    return <div className="tier-row" key={role.id}>
      <b>{role.mark} {role.name}</b>
      <div className="source-margin-fields">
        <label><span className="lbl">Margin %</span><div className="inp"><input aria-label={role.id === "user" ? "Margin percent" : `${name}margin percent`} inputMode="decimal" value={draft[role.id].pct} onChange={e => set(role.id, { pct: e.target.value })} /></div></label>
        <label><span className="lbl">Fixed margin ($)</span><div className="inp"><input aria-label={role.id === "user" ? "Fixed margin" : `${name}fixed margin`} inputMode="decimal" value={draft[role.id].fixed} onChange={e => set(role.id, { fixed: e.target.value })} /></div></label>
      </div>
    </div>;
  })}</>;
}

export function MarginEditor({ title, margin, onSave, cost = "parent USD cost", original }: { title: string; margin: Margin; onSave: (margin: Margin | null) => Promise<void>; cost?: string; original?: string | null }) {
  const { toast, closeModal } = useAdmin();
  const [draft, setDraft] = useState(() => marginDraft(margin));
  const [busy, setBusy] = useState(false);
  async function save(remove: boolean) {
    const value = remove ? null : readMarginDraft(draft);
    if (!remove && !value) return toast("Fill all three margins: 0–1000% and $0–1000000", "bad");
    setBusy(true);
    try { await onSave(value); closeModal(); } catch (error) { toast(error instanceof Error ? error.message : "Margin could not be saved", "bad"); }
    setBusy(false);
  }
  return <Modal title={title}>
    {original === undefined ? null : <div style={{ marginBottom: 8 }}><OriginalCost cents={original} /></div>}
    <div className="note">Each price = {cost} × (1 + margin % / 100) + fixed margin ($). A margin saved here replaces the default margin for this one; it is not added to it.</div>
    <TierFields draft={draft} onChange={setDraft} />
    <button className="btn" disabled={busy} onClick={() => void save(false)}>SAVE MARGIN</button>
    <button className="btn ghost" disabled={busy} onClick={() => void save(true)}>USE DEFAULT MARGIN</button>
  </Modal>;
}

type MarginPlan = { id: string; label: string; product_name: string; price_cents: string; reseller_price_cents?: string | null; pro_price_cents?: string | null; cost_cents: string | null; margin: Margin | null; effectiveMargin: Margin };
export function IndividualMargins({ count, stamp, onChange, base = "/sources/upstream", cost }: { count: number | undefined; stamp: number; onChange: () => void; base?: string; cost?: string }) {
  const { call, openModal, toast } = useAdmin();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [only, setOnly] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const plans = useAdminQuery<Paged<MarginPlan>>(`${base}/plans`, { q: search.trim(), page: String(page), limit: "20", ...(only ? { only: "individual" } : {}) });
  // The card above reloads after a Load, Save or Apply; this list shows the same plans, so it reloads with it.
  const refetchPlans = plans.refetch;
  useEffect(() => { if (stamp) void refetchPlans(); }, [stamp, refetchPlans]);
  const shown = (plans.data?.data ?? []).filter(plan => plan.margin);
  const remove = (ids: string[] | "all", n: number) => openModal(<Confirm title="Remove individual margins" yes={`Remove ${n}`} danger
    text={<>Remove the individual margin from <b>{ids === "all" ? "every plan" : `${n} plan${n === 1 ? "" : "s"}`}</b>? They go back to the duration / default margin and their prices are updated right away.</>}
    onYes={async () => {
      try { const out = await call<{ cleared: number }>("POST", `${base}/plan-margins/clear`, { body: clearMarginsBody(ids) }); toast(`${out.cleared} individual margin${out.cleared === 1 ? "" : "s"} removed`, "ok"); setPicked([]); }
      catch (error) { toast(error instanceof Error ? error.message : "Could not remove the margins", "bad"); }
      await plans.refetch(); onChange();
    }} />);
  return <details className="source-individual"><summary>Individual product / plan margins{count ? ` (${count})` : ""}</summary>
    <div className="note">A plan with an individual margin uses only that margin: the default and duration margins never touch it, also after Load or Apply. Saving a margin updates prices right away; prices edited directly in Products are replaced.</div>
    <div className="inp" style={{ marginTop: 10 }}><input aria-label="Search individual margins" placeholder="Search product or duration…" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} /></div>
    <div className="bulk-bar">
      <label className="bulk-pick"><input type="checkbox" checked={only} onChange={e => { setOnly(e.target.checked); setPage(1); }} /> Show only individual</label>
      {shown.length ? <button className="ib" onClick={() => setPicked(old => [...new Set([...old, ...shown.map(plan => plan.id)])])}>Select these</button> : null}
      {picked.length ? <button className="ib" onClick={() => setPicked([])}>Clear</button> : null}
      <button className="ib r" disabled={!picked.length} onClick={() => remove(picked, picked.length)}>Remove selected{picked.length ? ` (${picked.length})` : ""}</button>
      <button className="ib r" disabled={count === 0} onClick={() => remove("all", count ?? 0)}>Remove all{count ? ` (${count})` : ""}</button>
    </div>
    {plans.error ? <div className="srcout bad">Update your Railway server to manage individual margins.</div> : null}
    {plans.isLoading ? <div className="note">Loading plans…</div> : null}
    {plans.data?.data.map(plan => <div className="source-margin-row" key={plan.id}>
      <div><b>{plan.margin ? <input type="checkbox" className="bulk-box" aria-label={`Select ${plan.product_name} ${plan.label}`} checked={picked.includes(plan.id)} onChange={e => setPicked(old => e.target.checked ? [...old, plan.id] : old.filter(id => id !== plan.id))} /> : null} {plan.product_name} · {plan.label}</b>
        <div className="note">{plan.margin ? <span className="tag p">INDIVIDUAL</span> : "Inherited"} · {marginText(plan.effectiveMargin)}<br /><OriginalCost cents={plan.cost_cents} /> · Your price {tierPrices(plan)}</div></div>
      <button className="ib" onClick={() => openModal(<MarginEditor title={`${plan.product_name} · ${plan.label}`} margin={plan.margin ?? plan.effectiveMargin} original={plan.cost_cents} {...(cost ? { cost } : {})} onSave={async margin => {
        let updated = 0;
        try { updated = await saveMarginAndApply(call, `${base}/plans/${plan.id}/margin`, { margin }, `${base}/apply-margins`); } finally { await plans.refetch(); onChange(); }
        toast(`Margin saved. Updated ${updated} plan prices.`, "ok");
      }} />)}>Edit margin</button>
    </div>)}
    {plans.data && !plans.data.data.length ? <div className="note">{only ? "No plan has an individual margin." : "No synced plans match."}</div> : null}
    <Pager page={page} total={plans.data?.total ?? 0} limit={20} onPage={setPage} />
  </details>;
}

import { Ic } from "@/components/icon";
import { Percent } from "lucide-react";
import { useEffect, useState } from "react";
import { money, useAction, useAdmin, useAdminQuery } from "@/components/admin/core";
import type { Margin } from "@/lib/margins";
import { readSubMargin, subMarginText, subPriceCents, type SubMarginKind } from "@/lib/sub-margin";

const EXAMPLE_CENTS = 100;

/** The seller's one default margin for all sub-sellers, on every product. */
export function SubMarginCard() {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const saved = useAdminQuery<{ margin: Margin | null }>("/sub-sellers/default-margin");
  const data = saved.data;
  const [form, setForm] = useState<{ kind: SubMarginKind; value: string } | null>(null);
  useEffect(() => { if (data && !form) setForm({ kind: data.margin?.kind ?? "pct", value: data.margin ? String(data.margin.value) : "" }); }, [data, form]);
  const head = <h3><span className="ei"><Percent aria-hidden="true" /></span> Default margin for all sub-sellers</h3>;
  if (!data || !form) return saved.error ? <div className="card ss-card">{head}<p className="ss-text">This box could not be loaded. If it stays like this, the server has not been updated yet.</p></div> : null;
  const typed = readSubMargin(form.kind, form.value);
  async function save(margin: Margin | null) {
    const done = await run(() => call<{ margin: Margin | null }>("PUT", "/sub-sellers/default-margin", { body: { margin } }), margin ? "Default margin saved" : "Default margin removed");
    if (done) setForm({ kind: done.margin?.kind ?? form?.kind ?? "pct", value: done.margin ? String(done.margin.value) : "" });
  }
  function submit() {
    if (!typed.ok) return toast(typed.error, "bad");
    void save(typed.margin);
  }
  return (
    <div className="card ss-card" data-testid="sub-margin">
      {head}
      <p className="ss-text">One margin, added to your own price on every product, for every sub-seller. A default price or a special price you set for a plan still wins.</p>
      <p className="ss-text">Now: <b>{data.margin ? subMarginText(data.margin) : "no margin"}</b></p>
      <div className="ss-tabs" role="group" aria-label="Margin type">
        <button type="button" className={form.kind === "pct" ? "on g" : ""} aria-pressed={form.kind === "pct"} onClick={() => setForm({ ...form, kind: "pct" })}>Percent (%)</button>
        <button type="button" className={form.kind === "fixed" ? "on g" : ""} aria-pressed={form.kind === "fixed"} onClick={() => setForm({ ...form, kind: "fixed" })}>Amount ($)</button>
      </div>
      <label className="ss-lbl" htmlFor="sub-margin-value">{form.kind === "pct" ? "Margin (%)" : "Margin ($)"}</label>
      <input id="sub-margin-value" className="tx" inputMode="decimal" placeholder={form.kind === "pct" ? "10" : "0.50"} value={form.value} onChange={(event) => setForm({ ...form, value: event.target.value })} />
      {typed.ok && typed.margin ? <p className="ss-text" data-testid="sub-margin-example">Example: your price {money(EXAMPLE_CENTS)} → sub-sellers pay <b className="g">{money(subPriceCents(EXAMPLE_CENTS, typed.margin))}</b>.</p> : null}
      <div className="ss-foot">
        <button type="button" className="ss-line" disabled={busy || !data.margin} onClick={() => void save(null)}>Remove margin</button>
        <button type="button" className="btn" disabled={busy} onClick={submit}><Ic n="save" /> Save margin</button>
      </div>
    </div>
  );
}

import { Ic } from "@/components/icon";
import { BULK_EXAMPLE, parseBulk, resolveBulk, searchProducts, type BulkPicks, type BulkRow } from "@/lib/bulk-prices";
import { MARGIN_ROLES, type MarginRole, type PricedProduct, type PricingInfo } from "@/lib/margins";
import { ChevronDown, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useAction, useAdmin, type Paged } from "./core";

const ALL_ROLES = MARGIN_ROLES.map((r) => r.id);
/** The example with a product and a plan of this shop in it, so its lines find something. */
function exampleFor(sample: PricedProduct | undefined): string {
  const plan = sample?.plans[0];
  if (!sample || !plan) return BULK_EXAMPLE;
  return BULK_EXAMPLE.replaceAll("alpha | 7 |", `${sample.name} | ${plan.label} |`).replaceAll("alpha | 30 |", `${sample.name} | ${(sample.plans[1] ?? plan).label} |`).replaceAll("alpha |", `${sample.name} |`);
}

function Row({ row, catalog, onPick }: { row: BulkRow; catalog: readonly PricedProduct[]; onPick: (of: "product" | "plan", id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const pickProduct = row.state === "choose" && row.of === "product";
  const results = open ? searchProducts(catalog, q) : [];
  return (
    <div className={`bulk-row ${row.state}`} data-testid={`bulk-line-${row.n}`}>
      <small>Line {row.n}: <code>{row.raw}</code></small>
      {row.state === "ok" ? row.changes.map((c) => (
        <div key={c.request.path}>
          <b>{c.title}</b>
          {c.lines.length ? c.lines.map((l, i) => (
            <span className="bulk-price" key={i}>{c.lines.some((x) => x.what !== l.what) ? `${l.what} · ` : ""}{l.role}: {l.before} → <strong>{l.after}</strong>{l.margin !== l.after ? <i> {l.margin}</i> : null}</span>
          )) : <span className="bulk-price">No price changes: every plan has its own margin for these roles.</span>}
        </div>
      )) : <span className="bulk-msg">{row.message}</span>}
      {row.state === "choose" || row.pickable ? (
        <span className="bulk-choices">
          {row.state === "choose" ? row.choices.map((c) => <button type="button" className="ib o" key={c.id} onClick={() => { onPick(row.of, c.id); setOpen(false); }}>{c.label}</button>) : null}
          {row.pickable ? <button type="button" className="ib" aria-expanded={open} onClick={() => setOpen(!open)}><Search size={15} aria-hidden="true" /> {pickProduct ? "Search products" : "Change product"}</button> : null}
        </span>
      ) : null}
      {open ? (
        <div className="bulk-find">
          <div className="inp"><input autoFocus aria-label={`Search products for line ${row.n}`} placeholder="Type a product name" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {results.length ? <span className="bulk-choices">{results.map((c) => <button type="button" className="ib o" key={c.id} onClick={() => { onPick("product", c.id); setOpen(false); setQ(""); }}>{c.label}</button>)}</span>
            : <span className="note">{q.trim() ? "No product of your shop has these letters." : "Type a few letters of the product, then pick it."}</span>}
        </div>
      ) : null}
    </div>
  );
}

/** Many prices at once from typed lines: checked against the shop first, saved only on "Apply". No assistant and no AI limit. */
export function BulkPrices({ info, sample }: { info: PricingInfo; sample?: PricedProduct | undefined }) {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const [text, setText] = useState("");
  const [roles, setRoles] = useState<ReadonlySet<MarginRole>>(() => new Set(ALL_ROLES));
  const [catalog, setCatalog] = useState<PricedProduct[] | null>(null);
  const [picks, setPicks] = useState<BulkPicks>({});
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState("");
  const [report, setReport] = useState<{ saved: number; failed: string[] } | null>(null);
  const rows = useMemo(() => (catalog ? resolveBulk(parseBulk(text), catalog, info.default, info.inrPerUsd, roles, picks) : []), [catalog, text, info.default, info.inrPerUsd, roles, picks]);
  const jobs = rows.flatMap((r) => (r.state === "ok" ? r.changes.map((change) => ({ n: r.n, change })) : []));
  const waiting = rows.filter((r) => r.state === "error" || r.state === "choose").length;

  async function check() {
    if (!parseBulk(text).length) return toast("Type at least one line first", "bad");
    setLoading(true);
    setReport(null);
    try {
      // Every product of the shop, so a few letters can be looked for in all of them.
      const all: PricedProduct[] = [];
      for (let page = 1; page <= 500; page++) {
        const got = await call<Paged<PricedProduct>>("GET", "/margins/products", { query: { page: String(page), limit: "100" } });
        all.push(...got.data);
        if (!got.data.length || all.length >= got.total) break;
      }
      setPicks({});
      setCatalog(all);
    } catch (error) { toast(error instanceof Error ? error.message : "Could not read the products", "bad"); }
    setLoading(false);
  }
  async function apply() {
    let saved = 0;
    const failed: string[] = [];
    await run(async () => {
      for (const [i, job] of jobs.entries()) {
        setProgress(`Saving ${i + 1} of ${jobs.length}…`);
        try { await call("PUT", job.change.request.path, { body: job.change.request.body }); saved += 1; }
        catch (error) { failed.push(`Line ${job.n}, ${job.change.title}: ${error instanceof Error ? error.message : "not saved"}`); }
      }
    });
    setProgress("");
    setCatalog(null);
    setReport({ saved, failed });
  }
  const toggle = (role: MarginRole) => setRoles((now) => { const next = new Set(now); if (next.has(role)) next.delete(role); else next.add(role); return next; });
  const pick = (n: number) => (of: "product" | "plan", id: string) => setPicks((now) => ({ ...now, [n]: of === "product" ? { product: id } : { ...now[n], plan: id } }));

  return (
    <details className="price-item" data-testid="bulk-update">
      <summary>
        <span><b>Bulk update</b><span className="note">Many prices at once from typed lines. Works without the assistant.</span></span>
        <ChevronDown className="chev" aria-hidden="true" />
      </summary>
      <div className="price-body">
        <div className="note">One line per product or plan: <b>product | plan | role=value</b>. A few letters are enough: <b>alpha</b> finds Alpha VPN, <b>7</b> finds 7 Days, <b>1m</b> finds 1 Month.</div>
        <ul className="bulk-rules">
          <li><code>user=250₹</code> selling price (<b>=</b>)</li>
          <li><code>user=+40₹</code> margin on top of the cost (<b>=+</b>)</li>
          <li><code>user=+20%</code> a percentage is always a margin</li>
          <li><code>user=clear</code> back to the margin above</li>
          <li>Money: <code>₹</code> (or <code>rs</code>, <code>inr</code>), <code>$</code> (or <code>usd</code>), <code>%</code>. Bot prices are always ₹.</li>
          <li>Roles: <code>user</code> <code>reseller</code> <code>pro</code> <code>bot</code> <code>bot_reseller</code></li>
        </ul>
        <pre className="bulk-help" aria-label="Format examples">{BULK_EXAMPLE}</pre>
        <button type="button" className="ib o" onClick={() => { setText(exampleFor(sample)); setCatalog(null); setReport(null); }}>Put the example in the box</button>
        <div className="mg-group">Roles to change</div>
        <div className="bulk-roles" role="group" aria-label="Roles to change">
          {MARGIN_ROLES.map((r) => <button type="button" key={r.id} className={`chip ${roles.has(r.id) ? "on" : ""}`} aria-pressed={roles.has(r.id)} onClick={() => toggle(r.id)}>{r.name}</button>)}
        </div>
        <div className="note" style={{ margin: "6px 0 10px" }}>A role that is switched off here is not touched, even when a line names it.</div>
        <textarea className="tx bulk-text" aria-label="Bulk price lines" placeholder={"alpha | 7 | user=250₹ | reseller=230₹\nalpha | 30 | bot=+40₹"} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={text} onChange={(e) => { setText(e.target.value); setReport(null); }} />
        <div className="bulk-acts">
          <button className="btn" disabled={loading || busy} onClick={() => void check()}><Ic n="check" /> {loading ? "Checking…" : catalog ? "Check again" : "Check prices"}</button>
          <button type="button" className="ib r" disabled={loading || busy || !text} onClick={() => { setText(""); setCatalog(null); setPicks({}); setReport(null); }}><Ic n="trash" /> Clear box</button>
        </div>
        {catalog ? (
          <div className="bulk-result" aria-live="polite">
            {rows.length ? rows.map((row) => <Row key={row.n} row={row} catalog={catalog} onPick={pick(row.n)} />) : <div className="note">No lines to check.</div>}
            <div className="note" style={{ margin: "10px 0 0" }}>{jobs.length} change{jobs.length === 1 ? "" : "s"} ready{waiting ? `, ${waiting} line${waiting === 1 ? " needs" : "s need"} a fix and will not be saved` : ""}. Nothing is saved until you press Apply.</div>
            <button className="btn" disabled={busy || !jobs.length} onClick={() => void apply()}><Ic n="save" /> {progress || `Apply ${jobs.length} change${jobs.length === 1 ? "" : "s"}`}</button>
          </div>
        ) : null}
        {report ? (
          <div className="bulk-result" role="status">
            <div className={`bulk-row ${report.failed.length ? "error" : "ok"}`}>
              <b>{report.saved} change{report.saved === 1 ? "" : "s"} saved{report.failed.length ? `, ${report.failed.length} not saved` : ""}.</b>
              {report.failed.map((f) => <span className="bulk-msg" key={f}>{f}</span>)}
            </div>
          </div>
        ) : null}
      </div>
    </details>
  );
}

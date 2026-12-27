import { Ic } from "@/components/icon";
import { bulkExample, parseBulk, resolveBulk, searchProducts, type BulkLine, type BulkPicks, type BulkRow } from "@/lib/bulk-prices";
import { MARGIN_ROLES, type MarginRole, type PricedProduct, type PricingInfo } from "@/lib/margins";
import { ChevronDown, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useAction, useAdmin, useAdminQuery, useSettled, type Paged } from "./core";

const ALL_ROLES = MARGIN_ROLES.map((r) => r.id);
const PRODUCTS = "/margins/products";
/** What "Check prices" read: the lines as they were then and the products they were checked against. Typing in the box drops it, so nothing is worked out on every key. */
type Checked = { lines: BulkLine[]; catalog: PricedProduct[]; only?: PricedProduct };

/** The example with a product and plans of this shop in it, so its lines find something. */
function exampleFor(one: boolean, product: PricedProduct | undefined): string {
  const first = product?.plans[0];
  if (!product || !first) return bulkExample(one);
  return bulkExample(one, product.name, first.label, (product.plans[1] ?? first).label);
}

/** The product every line is for: looked up in the shop by a few letters, picked once. */
function OneProduct({ product, onPick }: { product: PricedProduct | null; onPick: (product: PricedProduct | null) => void }) {
  const [q, setQ] = useState("");
  const term = useSettled(q.trim());
  const found = useAdminQuery<Paged<PricedProduct>>(PRODUCTS, { q: term, page: "1", limit: "8" }, !product && term.length > 0, true);
  if (product) return (
    <div className="bulk-one" data-testid="bulk-product">
      <span><b>{product.name}</b><small>{product.plans.length ? `Plans: ${product.plans.map((p) => p.label).join(", ")}` : "No plans"}</small></span>
      <button type="button" className="ib" onClick={() => onPick(null)}>Change</button>
    </div>
  );
  const rows = term ? found.data?.data ?? [] : [];
  return (
    <div className="bulk-find" data-testid="bulk-product">
      <div className="inp"><Search aria-hidden="true" /><input aria-label="Product for all lines" placeholder="Search the product" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {rows.length ? <span className="bulk-choices">{rows.map((p) => <button type="button" className="ib o" key={p.id} onClick={() => { onPick(p); setQ(""); }}>{p.name}</button>)}</span>
        : term && q.trim() === term && !found.isFetching ? <span className="note">{found.isError ? "Could not read the products." : "No product found."}</span> : null}
    </div>
  );
}

function Row({ row, catalog, onPick, onDrop }: { row: BulkRow; catalog: readonly PricedProduct[]; onPick: (of: "product" | "plan", id: string) => void; onDrop: () => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  // Only a line whose product was not found offers the search.
  const noProduct = row.state === "choose" && row.of === "product";
  const results = open ? searchProducts(catalog, q) : [];
  return (
    <div className={`bulk-row ${row.state}`} data-testid={`bulk-line-${row.n}`}>
      <div className="bulk-top"><small>Line {row.n}: <code>{row.raw}</code></small><button type="button" className="bulk-drop" aria-label={`Remove line ${row.n}`} onClick={onDrop}><X size={16} aria-hidden="true" /></button></div>
      {row.state === "ok" ? row.changes.map((c) => (
        <div key={c.request.path}>
          <b>{c.title}</b>
          {c.lines.length ? c.lines.map((l, i) => (
            <span className="bulk-price" key={i}>{c.lines.some((x) => x.what !== l.what) ? `${l.what} · ` : ""}{l.role}: {l.before} → <strong>{l.after}</strong>{l.margin !== l.after ? <i> {l.margin}</i> : null}</span>
          )) : <span className="bulk-price">No price changes: every plan has its own margin for these roles.</span>}
        </div>
      )) : <span className="bulk-msg">{row.message}</span>}
      {row.state === "choose" ? (
        <span className="bulk-choices">
          {row.choices.map((c) => <button type="button" className="ib o" key={c.id} onClick={() => { onPick(row.of, c.id); setOpen(false); }}>{c.label}</button>)}
          {noProduct ? <button type="button" className="ib" aria-expanded={open} onClick={() => setOpen(!open)}><Search size={15} aria-hidden="true" /> Search products</button> : null}
        </span>
      ) : null}
      {open && noProduct ? (
        <div className="bulk-find">
          <div className="inp"><input autoFocus aria-label={`Search products for line ${row.n}`} placeholder="Type a product name" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {results.length ? <span className="bulk-choices">{results.map((c) => <button type="button" className="ib o" key={c.id} onClick={() => { onPick("product", c.id); setOpen(false); setQ(""); }}>{c.label}</button>)}</span>
            : <span className="note">{q.trim() ? "No product of your shop has these letters." : "Type a few letters of the product, then pick it."}</span>}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Many prices at once from typed lines: checked against the shop first, saved only on "Apply". No assistant and no AI limit.
 * Owner's rule (2026-12-27): a bulk update is usually for one product, so the product is picked once and a line starts with the plan;
 * "Many products" keeps the longer line that names its product.
 */
export function BulkPrices({ info, sample }: { info: PricingInfo; sample?: PricedProduct | undefined }) {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const [one, setOne] = useState(true);
  const [product, setProduct] = useState<PricedProduct | null>(null);
  const [help, setHelp] = useState(false);
  const [text, setText] = useState("");
  const [roles, setRoles] = useState<ReadonlySet<MarginRole>>(() => new Set(ALL_ROLES));
  const [checked, setChecked] = useState<Checked | null>(null);
  const [picks, setPicks] = useState<BulkPicks>({});
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState("");
  const [report, setReport] = useState<{ saved: number; failed: string[] } | null>(null);
  const rows = useMemo(() => (checked ? resolveBulk(checked.lines, checked.catalog, info.default, info.inrPerUsd, roles, picks, checked.only) : []), [checked, info.default, info.inrPerUsd, roles, picks]);
  const jobs = rows.flatMap((r) => (r.state === "ok" ? r.changes.map((change) => ({ n: r.n, change })) : []));
  const waiting = rows.filter((r) => r.state === "error" || r.state === "choose").length;
  const format = one ? "plan | role=value" : "product | plan | role=value";
  const reset = () => { setChecked(null); setPicks({}); setReport(null); };

  async function check() {
    if (one && !product) return toast("Pick the product first", "bad");
    const lines = parseBulk(text, one);
    if (!lines.length) return toast("Type at least one line first", "bad");
    setLoading(true);
    setReport(null);
    try {
      const page = (query: Record<string, string>) => call<Paged<PricedProduct>>("GET", PRODUCTS, { query });
      let next: Checked;
      if (one && product) {
        // Only this product is read again, so its prices are the ones of now.
        const fresh = (await page({ q: product.name, page: "1", limit: "100" })).data.find((p) => p.id === product.id) ?? product;
        next = { lines, catalog: [fresh], only: fresh };
      } else {
        // Every product of the shop, so a few letters can be looked for in all of them.
        const all: PricedProduct[] = [];
        for (let n = 1; n <= 500; n++) {
          const got = await page({ page: String(n), limit: "100" });
          all.push(...got.data);
          if (!got.data.length || all.length >= got.total) break;
        }
        next = { lines, catalog: all };
      }
      setPicks({});
      setChecked(next);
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
    setChecked(null);
    setReport({ saved, failed });
  }
  /** Takes one checked line out of the list and out of the box; the lines after it move up one number, with what was picked for them. */
  function drop(n: number) {
    if (!checked) return;
    const left = checked.lines.filter((l) => l.n !== n).map((l) => (l.n > n ? { ...l, n: l.n - 1 } : l));
    setText((now) => now.split(/\r?\n/).filter((_, i) => i !== n - 1).join("\n"));
    setPicks((now) => { const next: BulkPicks = {}; for (const [key, value] of Object.entries(now)) { const at = Number(key); if (at !== n) next[at > n ? at - 1 : at] = value; } return next; });
    setChecked(left.length ? { ...checked, lines: left } : null);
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
        <div className="seg" role="group" aria-label="What the lines are for">
          <button type="button" className={one ? "on" : ""} aria-pressed={one} onClick={() => { setOne(true); reset(); }}>One product</button>
          <button type="button" className={one ? "" : "on"} aria-pressed={!one} onClick={() => { setOne(false); reset(); }}>Many products</button>
        </div>
        {one ? <OneProduct product={product} onPick={(p) => { setProduct(p); reset(); }} /> : null}
        <div className="bulk-format">
          <span className="note">Each line: <b>{format}</b><br /><code>user=250₹</code> price · <code>user=+40₹</code> margin · <code>user=+20%</code></span>
          <button type="button" className="ib" aria-expanded={help} onClick={() => setHelp(!help)}>{help ? "Hide help" : "Format help"}</button>
        </div>
        {help ? (
          <div data-testid="bulk-help">
            <ul className="bulk-rules">
              <li><code>user=250₹</code> selling price (<b>=</b>)</li>
              <li><code>user=+40₹</code> margin on top of the cost (<b>=+</b>)</li>
              <li><code>user=+20%</code> a percentage is always a margin</li>
              <li><code>user=clear</code> back to the margin above</li>
              <li>Money: <code>₹</code> (or <code>rs</code>, <code>inr</code>), <code>$</code> (or <code>usd</code>), <code>%</code>. Bot prices are always ₹.</li>
              <li>Roles: <code>user</code> <code>reseller</code> <code>pro</code> <code>bot</code> <code>bot_reseller</code></li>
              <li>A few letters are enough: {one ? null : <><code>alpha</code> finds Alpha VPN, </>}<code>7</code> finds 7 Days, <code>1m</code> finds 1 Month, <code>all</code> is every plan.</li>
            </ul>
            <pre className="bulk-help" aria-label="Format examples">{bulkExample(one)}</pre>
            <button type="button" className="ib o" onClick={() => { setText(exampleFor(one, one ? product ?? undefined : sample)); reset(); }}>Put the example in the box</button>
          </div>
        ) : null}
        <textarea className="tx bulk-text" aria-label="Bulk price lines" placeholder={one ? "7 | user=250₹ | reseller=230₹\n30 | bot=+40₹" : "alpha | 7 | user=250₹ | reseller=230₹\nalpha | 30 | bot=+40₹"} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={text} onChange={(e) => { setText(e.target.value); if (checked || report) reset(); }} />
        <div className="bulk-roles" role="group" aria-label="Roles to change">
          {MARGIN_ROLES.map((r) => <button type="button" key={r.id} className={`chip ${roles.has(r.id) ? "on" : ""}`} aria-pressed={roles.has(r.id)} onClick={() => toggle(r.id)}>{r.name}</button>)}
        </div>
        <div className="note" style={{ margin: "6px 0 10px" }}>A role switched off here is not touched, even when a line names it.</div>
        <div className="bulk-acts">
          <button className="btn" disabled={loading || busy} onClick={() => void check()}><Ic n="check" /> {loading ? "Checking…" : "Check prices"}</button>
          <button type="button" className="ib r" disabled={loading || busy || !text} onClick={() => { setText(""); reset(); }}><Ic n="trash" /> Clear box</button>
        </div>
        {checked ? (
          <div className="bulk-result" aria-live="polite">
            {rows.map((row) => <Row key={`${row.n} ${row.raw}`} row={row} catalog={checked.catalog} onPick={pick(row.n)} onDrop={() => drop(row.n)} />)}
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

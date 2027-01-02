import { Eye, EyeOff, PackagePlus } from "lucide-react";
import { Toggle, useAction, useAdmin, useAdminQuery } from "@/components/admin/core";

export type SubProduct = { id: string; name: string; shown: boolean; is_new: boolean; disabled?: boolean };
type Change = { productId: string; shown: boolean };

/** The products still waiting for the seller: new in the shop and not shown to sub-sellers yet. */
export const waitingProducts = (list: SubProduct[]) => list.filter((p) => p.is_new && !p.shown);

/**
 * Which of the seller's products their sub-sellers can see. A product new in the shop stays hidden from sub-sellers until the
 * seller shows it here (server rule, `server/src/routes/subsellers.js`); this card only shows and sends that choice.
 */
export function SubProductsCard() {
  const { call } = useAdmin();
  const { run, busy } = useAction();
  const saved = useAdminQuery<{ data: SubProduct[] }>("/sub-sellers/products");
  const head = <h3><span className="ei"><PackagePlus aria-hidden="true" /></span> Products for sub-sellers</h3>;
  if (!saved.data) return saved.error ? <div className="card ss-card">{head}<p className="ss-text">This box could not be loaded. If it stays like this, the server has not been updated yet.</p></div> : null;
  const list = saved.data.data;
  const waiting = waitingProducts(list);
  const send = (items: Change[], done: string) => void run(() => call("PUT", "/sub-sellers/products", { body: { items } }), done);
  return (
    <div className="card ss-card" data-testid="sub-products">
      {head}
      <p className="ss-text">A new product in the shop stays hidden from your sub-sellers. Set your margin or prices for it first, then switch it on here.</p>
      {waiting.length ? (
        <>
          <p className="ss-text" data-testid="sub-products-waiting"><b>{waiting.length} new product(s)</b> hidden from your sub-sellers.</p>
          <button type="button" className="ss-line wide" disabled={busy} onClick={() => send(waiting.map((p) => ({ productId: p.id, shown: true })), "New products shown to your sub-sellers")}>Show all new products</button>
        </>
      ) : null}
      {list.length ? (
        <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
          {list.map((p) => (
            <div key={p.id} data-testid="sub-product" style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", gap: 10, alignItems: "center" }}>
              <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                <span className="ei">{p.shown ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}</span> {p.name}
                {p.is_new ? <span className="tag g" style={{ marginLeft: 6 }}>New</span> : null}
                {p.shown ? null : <span className="tag r" style={{ marginLeft: 6 }}>Hidden</span>}
              </span>
              <Toggle on={p.shown} disabled={busy} label={`Show ${p.name} to sub-sellers`} onChange={(next) => send([{ productId: p.id, shown: next }], next ? `${p.name} shown to your sub-sellers` : `${p.name} hidden from your sub-sellers`)} />
            </div>
          ))}
        </div>
      ) : <p className="ss-text">There are no products in your shop yet.</p>}
    </div>
  );
}

import { useState } from "react";
import { Modal, useAction, useAdmin } from "./core";

type Result = { found: number; added: number; already: number; skipped: number; balance_paise: string; unclear: string[]; unclear_count: number; orders_added?: number; payments_added?: number; refunds_added?: number; wallet_lines_added?: number; kept_balance?: { id: string; paise: string }[]; kept_balance_count?: number };
export const isDatabaseAddress = (value: string) => /^postgres(ql)?:\/\/\S+$/.test(value.trim());

/** Brings the customers of the owner's older, separately built bot into this hosted bot. The address is sent once and never kept. */
export function ImportUsersModal({ bot }: { bot: { id: string; name: string } }) {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const [url, setUrl] = useState("");
  const [done, setDone] = useState<Result | null>(null);
  async function go() {
    if (!isDatabaseAddress(url)) return toast("Paste the PostgreSQL address of the old bot, starting with postgres://", "bad");
    const result = await run(() => call("POST", `/hosted-bots/${bot.id}/import-users`, { body: { databaseUrl: url.trim() } }) as Promise<Result>);
    if (result) { setDone(result); setUrl(""); }
  }
  return (
    <Modal title={`Bring users into ${bot.name}`}>
      {done ? (
        <div className="note" style={{ fontSize: 13 }}>
          <b>{done.added}</b> users added with ₹{(Number(done.balance_paise) / 100).toFixed(2)} of balance in total.<br />
          {done.orders_added ?? 0} old orders and {done.payments_added ?? 0} old payments were added to their history, with {done.refunds_added ?? 0} refunded orders and {done.wallet_lines_added ?? 0} wallet lines.<br />
          {done.already} were already in this bot and were left as they are.{done.skipped ? <><br />{done.skipped} rows had no Telegram ID and were skipped.</> : null}
          {done.kept_balance_count ? <><br />{done.kept_balance_count} of them have an empty wallet here but had money in the old bot. Add it by hand: {(done.kept_balance ?? []).map((u) => `${u.id} ₹${(Number(u.paise) / 100).toFixed(2)}`).join(", ")}</> : null}
          {done.unclear_count ? <><br />{done.unclear_count} came in with ₹0 because their old balance could not be read: {done.unclear.join(", ")}</> : null}
        </div>
      ) : (
        <>
          <div className="note" style={{ fontSize: 13, marginBottom: 10 }}>Paste the PostgreSQL address of the old bot. It is only read, never changed, and the address is not saved. Users come over with their balance, phone number, orders, keys, payments and wallet history. Users this bot already has keep their balance, so running this twice adds nothing twice. Stop the old bot first so no balance changes while you move.</div>
          <input className="tx" type="password" autoComplete="off" aria-label="Old bot database address" placeholder="postgresql://user:password@host:5432/db" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="btn" style={{ marginTop: 10 }} disabled={busy} onClick={() => void go()}>{busy ? "BRINGING USERS…" : "BRING USERS"}</button>
        </>
      )}
    </Modal>
  );
}

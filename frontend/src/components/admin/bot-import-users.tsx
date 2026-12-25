import { useState } from "react";
import { Modal, useAction, useAdmin } from "./core";

type Result = { found: number; added: number; already: number; skipped: number; balance_paise: string; unclear: string[]; unclear_count: number; orders_added?: number; payments_added?: number; refunds_added?: number; wallet_lines_added?: number; kept_balance?: { id: string; paise: string }[]; kept_balance_count?: number };
export const isDatabaseAddress = (value: string) => /^postgres(ql)?:\/\/\S+$/.test(value.trim());
// Mirrors MAX_FILE_BYTES in server/src/bot/import-file.js.
export const MAX_BACKUP_BYTES = 8 * 1024 * 1024;
const asBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.addEventListener("load", () => resolve(typeof reader.result === "string" ? reader.result.replace(/^data:[^,]*,/, "") : ""));
  reader.addEventListener("error", () => reject(new Error("The file could not be read")));
  reader.readAsDataURL(file);
});

/** Brings the customers of the owner's older, separately built bot into this hosted bot. The address is sent once and never kept. */
export function ImportUsersModal({ bot }: { bot: { id: string; name: string } }) {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [done, setDone] = useState<Result | null>(null);
  async function go() {
    if (file) {
      if (file.size > MAX_BACKUP_BYTES) return toast("This backup file is larger than 8 MB", "bad");
      const result = await run(async () => call<Result>("POST", `/hosted-bots/${bot.id}/import-file`, { body: { file: await asBase64(file) } }));
      if (result) { setDone(result); setFile(null); setUrl(""); }
      return;
    }
    if (!isDatabaseAddress(url)) return toast("Choose the backup file (.db) of the old bot, or paste its PostgreSQL address starting with postgres://", "bad");
    const result = await run(() => call<Result>("POST", `/hosted-bots/${bot.id}/import-users`, { body: { databaseUrl: url.trim() } }));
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
          <div className="note" style={{ fontSize: 13, marginBottom: 10 }}>Choose the backup file (.db) of the old bot, or paste its PostgreSQL address. It is only read, never changed, and neither the file nor the address is saved. Nothing this bot already has is deleted. Users come over with their balance, phone number, orders, keys, payments and wallet history. Users this bot already has keep their balance, so running this twice adds nothing twice. Stop the old bot first so no balance changes while you move.</div>
          <span className="lbl">Backup file (.db)</span>
          <input className="tx" type="file" accept=".db,.sqlite,.sqlite3" aria-label="Old bot backup file" style={{ height: "auto", padding: 8 }} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <span className="lbl" style={{ marginTop: 10 }}>Or its PostgreSQL address</span>
          <input className="tx" type="password" disabled={file !== null} autoComplete="off" aria-label="Old bot database address" placeholder="postgresql://user:password@host:5432/db" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="btn" style={{ marginTop: 10 }} disabled={busy} onClick={() => void go()}>{busy ? "Bringing users…" : "Bring users"}</button>
        </>
      )}
    </Modal>
  );
}

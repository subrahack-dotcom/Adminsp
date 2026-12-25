import { Ic } from "@/components/icon";
import { useState } from "react";
import { Modal, SaveSwitches, Toggle, sendTogether, useAction, useAdmin, useAdminQuery, useSwitches } from "./core";
import { Confirm } from "./users";

type DefaultCategory = { id: string; name: string; emoji: string; pids: string[] };
// multi comes from a server where a product may sit in several default categories; an older server moves it instead.
type Defaults = { max: number; multi?: boolean; products: { id: string; name: string }[]; categories: DefaultCategory[] };
const PATH = "/hosted-bots/default-categories";

/** Which products sit in one default category. A product may be switched on in several categories. */
function DefaultProducts({ categoryId }: { categoryId: string }) {
  const { call } = useAdmin();
  // Keys are product ids. One at a time: on an older server switching a product on moves it out of another category.
  const switches = useSwitches((changes) => sendTogether(changes.map(([pid, on]) => () => call("POST", `${PATH}/${categoryId}/products`, { body: { pid, on } }))));
  const q = useAdminQuery<Defaults>(PATH);
  const [search, setSearch] = useState("");
  const cat = q.data?.categories.find((c) => c.id === categoryId);
  if (!q.data || !cat) return <Modal title="Products">Loading…</Modal>;
  const term = search.trim().toLowerCase();
  const shown = q.data.products.filter((p) => !term || p.name.toLowerCase().includes(term));
  const elsewhere = (pid: string) => q.data.categories.filter((c) => c.id !== cat.id && c.pids.includes(pid)).map((c) => c.name).join(", ");
  return <Modal title={cat.name}>
    {q.data.multi ? <div className="note" style={{ marginBottom: 6 }}>A product can be in more than one category: switch it on in each category you want it shown in.</div> : null}
    <input className="tx" placeholder="Search products" aria-label="Search products" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
    <div className="note" style={{ margin: "6px 0" }}>{cat.pids.length} in this category · showing {shown.length} of {q.data.products.length} products</div>
    <div style={{ maxHeight: "52vh", overflow: "auto" }}>{q.data.products.length ? shown.map((p) => { const on = cat.pids.includes(p.id); const other = elsewhere(p.id); return <div className="sw" key={p.id}>
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}><b style={{ fontSize: 13 }}>{p.name}</b>{other ? <span className="note" style={{ display: "block" }}>{q.data.multi ? `Also in ${other}` : `Now in ${other}. Switching on moves it here.`}</span> : null}</span>
      <Toggle label={p.name} {...switches.bind(p.id, on)} /></div>; })
      : <div className="note">The shop has no products yet.</div>}</div>
    <SaveSwitches switches={switches} />
  </Modal>;
}
function DefaultCategoryBox({ category }: { category: DefaultCategory }) {
  const { call, openModal, toast } = useAdmin();
  const { run, busy } = useAction();
  const [emoji, setEmoji] = useState(category.emoji);
  const [name, setName] = useState(category.name);
  return <div className="cbox"><div className="r1"><input className="tx em" data-f="emoji" placeholder="Emoji" aria-label={`Emoji of ${category.name}`} value={emoji} maxLength={20} autoComplete="off" onChange={(e) => setEmoji(e.target.value)} />
    <input className="tx" data-f="name" value={name} maxLength={30} placeholder="Category name" aria-label={`Name of ${category.name}`} onChange={(e) => setName(e.target.value)} /></div>
    <div className="r2"><div className="cnt"><b>{category.pids.length}</b> products</div>
      <button className="ib" onClick={() => openModal(<DefaultProducts categoryId={category.id} />)}>Choose products</button>
      <button className="ib g" disabled={busy} onClick={() => { if (!name.trim()) return toast("Write a category name", "bad"); void run(() => call("POST", `${PATH}/${category.id}`, { body: { name: name.trim(), emoji: emoji.trim() } }), "Saved"); }}><Ic n="save" /> Save</button>
      <button className="ib r" disabled={busy} onClick={() => openModal(<Confirm title="Delete default category" yes="Delete" danger text={<>Delete <b>{category.name}</b>? Bots that already have it keep it.</>} onYes={() => run(() => call("DELETE", `${PATH}/${category.id}`), "Deleted")} />)}><Ic n="trash" /> Delete</button></div></div>;
}
/** Admin → Bot Hosting: the categories every bot gets by itself when its owner loads products. */
export function DefaultCategories() {
  const { call, toast } = useAdmin();
  const { run, busy } = useAction();
  const q = useAdminQuery<Defaults>(PATH);
  const [add, setAdd] = useState({ emoji: "", name: "" });
  // A server without this feature yet answers 404: the section is then left out.
  if (!q.data) return null;
  const d = q.data;
  async function create() {
    if (!add.name.trim()) return toast("Write a category name", "bad");
    const made = await run(() => call("POST", PATH, { body: { name: add.name.trim(), emoji: add.emoji.trim() } }), "Default category added");
    if (made) setAdd({ emoji: "", name: "" });
  }
  return <>
    <div className="sec">Default categories for bots ({d.categories.length}/{d.max})</div>
    <div className="note" style={{ marginBottom: 8 }}>Make categories here and put products in them. When a seller loads products into their bot, these categories are made in the bot by themselves and each loaded product goes into its category{d.multi ? ", or into each of them when you put it in several" : ""}. The seller can still change them afterwards.</div>
    {d.categories.map((c) => <DefaultCategoryBox key={c.id} category={c} />)}
    <div className="cbox"><div className="r1"><input className="tx em" data-f="emoji" placeholder="Emoji" aria-label="New default category emoji" value={add.emoji} maxLength={20} autoComplete="off" onChange={(e) => setAdd({ ...add, emoji: e.target.value })} />
      <input className="tx" data-f="name" placeholder="Category name" aria-label="New default category name" maxLength={30} value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} /></div>
      <button className="btn" style={{ margin: "10px 0 0", height: 42 }} disabled={busy} onClick={() => void create()}>＋ ADD DEFAULT CATEGORY</button></div>
  </>;
}

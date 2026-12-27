import type { LucideIcon } from "lucide-react";
import { LogOut, Menu, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { ThemeToggle } from "./theme-toggle";

export type MenuItem = { id: string; label: string; icon: LucideIcon; badge?: number };
export type MenuGroup = { title?: string; items: MenuItem[] };

export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" /></svg>
    </span>
  );
}

/**
 * The frame of the admin screens and the seller portal: top bar, menu (a drawer on a phone, a fixed column on a wide screen) and the
 * bottom bar of a phone. Which page is open lives in the address (/dashboard?page=…), so Back, refresh and links work.
 */
export function Shell(props: {
  title: string; name: string; avatar: string; line: ReactNode; menuLabel: string; groups: MenuGroup[]; bottom: MenuItem[]; current: string;
  go: (page: string) => void; signOut: () => Promise<void>; top?: ReactNode; banner?: ReactNode; children: ReactNode;
}) {
  const { current, go } = props;
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  const pick = (id: string) => { setOpen(false); go(id); };
  async function leave() {
    setProblem("");
    try { await props.signOut(); } catch { setProblem("Could not sign out. Check your connection and try again."); }
  }
  return (
    <div className="shell">
      <div id="app">
        {props.banner}
        <header className="top">
          <BrandMark />
          <div className="ttl">{props.title}</div>
          {props.top}
          <button className="burger menu" aria-label="menu" aria-expanded={open} onClick={() => setOpen(true)}><Menu aria-hidden="true" /></button>
        </header>
        <main id="view" data-pg={current}><div className="view-in" key={current}>{props.children}</div></main>
      </div>
      <nav className="bnav" aria-label="Main pages">
        {props.bottom.map((item) => (
          <button key={item.id} className={current === item.id ? "on" : ""} aria-current={current === item.id ? "page" : undefined} onClick={() => pick(item.id)}><item.icon aria-hidden="true" />{item.label}</button>
        ))}
        <button onClick={() => setOpen(true)}><Menu aria-hidden="true" />More</button>
      </nav>
      <div id="veil" role="presentation" className={open ? "on" : ""} onClick={() => setOpen(false)} />
      <aside id="drawer" className={open ? "on" : ""} aria-label={props.menuLabel}>
        <div className="me">
          <div className="av" aria-hidden="true">{props.avatar}</div>
          <div><b>{props.name}</b><span>{props.line}</span></div>
          <button className="x" aria-label="Close menu" onClick={() => setOpen(false)}><X aria-hidden="true" /></button>
        </div>
        <nav aria-label="All pages">
          {props.groups.map((group) => (
            <div key={group.title ?? "first"}>
              {group.title ? <div className="sep">{group.title}</div> : null}
              {group.items.map((item) => (
                <button key={item.id} className={current === item.id ? "mi on" : "mi"} aria-current={current === item.id ? "page" : undefined} onClick={() => pick(item.id)}>
                  <i aria-hidden="true"><item.icon /></i>{item.label}{item.badge ? <span className="bd">{item.badge}</span> : null}
                </button>
              ))}
            </div>
          ))}
          <ThemeToggle variant="menu" />
          <button className="mi logout" onClick={() => void leave()}><i aria-hidden="true"><LogOut /></i>Logout</button>
        </nav>
        {problem ? <p className="note bad" role="alert">{problem}</p> : null}
      </aside>
    </div>
  );
}

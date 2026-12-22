import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { adminApi, portalApi } from "@/lib/admin-auth.functions";

export type PageId =
  | "a-home" | "a-users" | "a-prod" | "a-keys" | "a-dep" | "a-host" | "a-mgr"
  | "a-api" | "a-src" | "a-reset" | "a-set" | "a-log" | "a-acct" | "a-cp" | "a-comp" | "a-notif" | "a-presets";
export type IconName =
  | "key" | "save" | "api" | "gear" | "empty" | "price" | "deposit" | "user" | "clock" | "warn" | "users" | "box"
  | "reset" | "log" | "bank" | "coins" | "check" | "trash" | "plus" | "cross" | "edit" | "test" | "catalog" | "wallet";
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Query = Record<string, string>;

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type AdminContext = {
  connected: boolean;
  role: string;
  portal: boolean;
  icons: Record<IconName, string>;
  titles: Record<string, string>;
  go: (page: string) => void;
  call: <T>(method: Method, path: string, options?: { query?: Query; body?: unknown }) => Promise<T>;
  toast: (message: string, kind?: "ok" | "bad") => void;
  openModal: (content: ReactNode) => void;
  closeModal: () => void;
};
const Context = createContext<AdminContext | null>(null);
export function useAdmin() {
  const value = useContext(Context);
  if (!value) throw new Error("Admin screens must render inside AdminProvider");
  return value;
}

export function AdminProvider(props: {
  connected: boolean;
  role: string;
  portal?: boolean;
  icons: Record<IconName, string>;
  titles: Record<string, string>;
  go: (page: string) => void;
  children: ReactNode;
}) {
  const sendAdmin = useServerFn(adminApi);
  const sendPortal = useServerFn(portalApi);
  const navigate = useNavigate();
  const [toastState, setToastState] = useState<{ message: string; kind: "ok" | "bad" | ""; on: boolean }>({ message: "", kind: "", on: false });
  const [modal, setModal] = useState<ReactNode>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const portal = props.portal ?? false;

  const toast = useCallback((message: string, kind?: "ok" | "bad") => {
    setToastState({ message, kind: kind ?? "", on: true });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToastState((state) => ({ ...state, on: false })), 3200);
  }, []);
  const call = useCallback(
    async <T,>(method: Method, path: string, options?: { query?: Query; body?: unknown }): Promise<T> => {
      const send = portal ? sendPortal : sendAdmin;
      const result = await send({ data: { method, path, ...(options?.query ? { query: options.query } : {}), ...(options?.body !== undefined ? { body: options.body } : {}) } });
      if (result.ok) {
        const parsed: T = JSON.parse(result.json);
        return parsed;
      }
      // The server session ended (expired, password changed, signed out elsewhere): back to sign in.
      if (result.status === 401) void navigate({ to: "/", replace: true });
      throw new ApiError(result.status, result.error);
    },
    [portal, sendAdmin, sendPortal, navigate],
  );
  useEffect(() => {
    document.addEventListener("focusin", keepFieldInView);
    return () => document.removeEventListener("focusin", keepFieldInView);
  }, []);
  const { connected, role, icons, titles, go } = props;
  const value = useMemo<AdminContext>(
    () => ({ connected, role, portal, icons, titles, go, call, toast, openModal: setModal, closeModal: () => setModal(null) }),
    [connected, role, portal, icons, titles, go, call, toast],
  );

  return (
    <Context.Provider value={value}>
      {props.children}
      <style>{MODAL_FIELDS_CSS}</style>
      <div id="toast" role="status" className={`${toastState.on ? "on" : ""} ${toastState.kind}`}>{toastState.message}</div>
      <div id="modal" role="presentation" className={modal ? "" : "hide"} onClick={(event) => { if (event.target === event.currentTarget) setModal(null); }}>
        {modal ? <div className="box" role="dialog" aria-modal="true" style={{ maxHeight: "min(86vh, 86dvh)", overflowY: "auto" }}>{modal}</div> : null}
      </div>
    </Context.Provider>
  );
}

/** Reads from the API server; stays idle (and shows nothing) until the server is connected. */
export function useAdminQuery<T>(path: string, query?: Query, enabled = true): UseQueryResult<T> {
  const { call, connected, portal } = useAdmin();
  return useQuery({
    queryKey: [portal ? "portal" : "admin", path, query ?? {}],
    queryFn: () => call<T>("GET", path, query ? { query } : undefined),
    enabled: connected && enabled,
    retry: false,
    staleTime: 30000,   // revisiting a screen shows saved data at once; every write refreshes lists anyway
  });
}

/** Runs a write, refreshes every list afterwards, and reports the real outcome in a toast. */
export function useAction() {
  const { toast, portal } = useAdmin();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (job: () => Promise<unknown>) => job(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [portal ? "portal" : "admin"] }),
  });
  const run = useCallback(
    async <T,>(job: () => Promise<T>, success?: string): Promise<T | undefined> => {
      try {
        let result: T | undefined;
        await mutation.mutateAsync(async () => { result = await job(); });
        if (success) toast(success, "ok");
        return result;
      } catch (error) {
        toast(error instanceof Error ? error.message : "Something went wrong", "bad");
        return undefined;
      }
    },
    [mutation, toast],
  );
  return { run, busy: mutation.isPending };
}

export function Ei({ n, p }: { n: IconName; p?: boolean }) {
  const { icons } = useAdmin();
  return <span className={p ? "ei p" : "ei"} dangerouslySetInnerHTML={{ __html: icons[n] }} />;
}

export function PageHead({ page }: { page: PageId }) {
  const { go, titles } = useAdmin();
  return (
    <>
      <button className="back" onClick={() => go("a-home")}>‹ Control Center</button>
      <div className="page-t" dangerouslySetInnerHTML={{ __html: titles[page] ?? "" }} />
    </>
  );
}

export function Empty({ icon = "empty", title, children }: { icon?: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div style={{ fontSize: 34 }}><Ei n={icon} /></div>
      <b>{title}</b>
      {children}
    </div>
  );
}

/** Loading, failure, "server not connected" and empty states for a list. */
export function ListState(props: { query: { isLoading: boolean; error: unknown; data: unknown }; empty: boolean; emptyTitle: string; emptyText?: ReactNode; icon?: IconName }) {
  const { connected } = useAdmin();
  if (!connected) return <Empty icon="warn" title="Server not connected">Nothing can be shown or saved until your server is deployed and its address is added.</Empty>;
  if (props.query.isLoading) return <div className="note" style={{ textAlign: "center", padding: 20 }} role="status">Loading…</div>;
  if (props.query.error) return <Empty icon="warn" title="Could not load">{props.query.error instanceof Error ? props.query.error.message : "Try again."}</Empty>;
  if (props.empty) return <Empty icon={props.icon ?? "empty"} title={props.emptyTitle}>{props.emptyText}</Empty>;
  return null;
}

// Phone keyboards in pop-ups (owner's report 2026-12-21): a tap on a box must bring the keyboard up at once.
// - touch-action: manipulation: the browser stops waiting for a second tap (double-tap zoom) before it focuses the box.
// - 16px text on touch screens: below that iPhones zoom the page on focus, which moves the box away from the finger.
// - the pop-up is sized by the visible screen (dvh), and the focused box is scrolled back into view once the keyboard is up.
const MODAL_FIELDS_CSS = `#modal input, #modal textarea, #modal select, #modal button { touch-action: manipulation; }
@media (pointer: coarse) { #modal input.tx, #modal textarea.tx, #modal select.tx, #modal .inp input { font-size: 16px; } }`;
function keepFieldInView(event: FocusEvent) {
  const field = event.target;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement) || !field.closest("#modal")) return;
  // The keyboard takes a moment to slide up; scrolling before that would use the old screen height.
  setTimeout(() => { if (document.activeElement === field) field.scrollIntoView({ block: "center", behavior: "smooth" }); }, 300);
}

export function Modal({ title, children }: { title: ReactNode; children: ReactNode }) {
  const { closeModal } = useAdmin();
  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
        <h3 style={{ margin: 0, flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{title}</h3>
        <button className="x" aria-label="Close" onClick={closeModal}>✕</button>
      </div>
      {children}
    </>
  );
}

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" className={on ? "tog on" : "tog"} role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} />;
}

/**
 * Sends many independent changes side by side, at most `limit` at a time, so many switches cost about one wait instead of one each.
 * Every started change is allowed to finish; the first failure is then thrown. Changes that must follow each other stay inside one job.
 */
export async function sendTogether(jobs: (() => Promise<unknown>)[], limit = 6): Promise<void> {
  let next = 0;
  const failures: unknown[] = [];
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      if (!job) continue;
      try { await job(); } catch (error) { failures.push(error); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
  if (failures.length) throw failures[0];
}

/**
 * Owner's rule: a switch changes on screen at once and nothing is sent until Save, so many switches cost one wait instead of one each.
 * `send` receives every changed switch (its key and its new state) and sends them the way the screen needs.
 */
export function useSwitches(send: (changes: [string, boolean][]) => Promise<unknown>, done = "Saved") {
  const { run, busy } = useAction();
  const [changes, setChanges] = useState<Record<string, boolean>>({});
  const flip = (key: string, saved: boolean, next: boolean) =>
    setChanges((now) => {
      const rest = Object.fromEntries(Object.entries(now).filter(([k]) => k !== key));
      return next === saved ? rest : { ...rest, [key]: next };
    });
  const save = async () => {
    const ok = await run(async () => { await send(Object.entries(changes)); return true; }, done);
    if (ok) setChanges({});
    return Boolean(ok);
  };
  return {
    count: Object.keys(changes).length,
    busy,
    save,
    cancel: () => setChanges({}),
    /** What a Toggle needs: `saved` is the state the server has now. */
    bind: (key: string, saved: boolean) => ({ on: changes[key] ?? saved, disabled: busy, onChange: (next: boolean) => flip(key, saved, next) }),
  };
}
/** Shows only while switches wait to be saved. `page` keeps it above the bottom menu of a full page. */
export function SaveSwitches({ switches, page = false }: { switches: ReturnType<typeof useSwitches>; page?: boolean }) {
  if (!switches.count) return null;
  return (
    <div className="row" data-testid="save-switches" style={{ position: "sticky", bottom: page ? "calc(72px + env(safe-area-inset-bottom, 0px))" : 0, zIndex: 5, marginTop: 10, padding: 8, borderRadius: 14, border: "1px solid var(--line)", background: "var(--card)" }}>
      <button type="button" className="btn ghost sm" disabled={switches.busy} onClick={switches.cancel}>Cancel</button>
      <button type="button" className="btn sm" style={{ flex: 1 }} disabled={switches.busy} onClick={() => void switches.save()}>{switches.busy ? "SAVING…" : `SAVE CHANGES (${switches.count})`}</button>
    </div>
  );
}

export function Pager({ page, total, limit, onPage }: { page: number; total: number; limit: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages <= 1) return null;
  return (
    <div className="row" style={{ margin: "10px 0" }}>
      <button className="btn ghost sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹ Prev</button>
      <div className="note" style={{ textAlign: "center" }}>Page {page} of {pages}</div>
      <button className="btn ghost sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next ›</button>
    </div>
  );
}

export type Paged<T> = { data: T[]; total: number; page: number; limit: number };
export const money = (cents: string | number | null | undefined) => `$${(Number(cents ?? 0) / 100).toFixed(2)}`;
/** "12.5" -> "12.50" style input for the server, or null when it is not a valid amount. */
export function amountInput(value: string): string | null {
  const trimmed = value.trim();
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(trimmed)) return null;
  return trimmed.replace(/^0+(?=\d)/, "");
}
const two = (n: number) => String(n).padStart(2, "0");
export function when(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  const hours = date.getHours();
  return `${two(date.getDate())}/${two(date.getMonth() + 1)}/${String(date.getFullYear()).slice(2)} ${two(hours % 12 || 12)}:${two(date.getMinutes())} ${hours < 12 ? "am" : "pm"}`;
}
export const newKey = () => `ui_${crypto.randomUUID().replaceAll("-", "")}`;

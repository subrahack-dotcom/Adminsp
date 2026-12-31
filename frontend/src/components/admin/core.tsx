import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Ban, Box, CircleCheck, ClipboardList, Clock3, Coins, CreditCard, FileText, Inbox, KeyRound, Landmark, Pencil, Plug, Plus, RotateCcw, Save, Settings, Tag, Trash2, TriangleAlert, User, Users, Wallet, X, Zap, type LucideIcon } from "lucide-react";
import { PAGE_ICONS } from "./page-icons";
import { PageIcon } from "@/components/icon";
import { adminApi, portalApi } from "@/lib/admin-auth.functions";
import type { SampleView } from "@/lib/sample";
import { sampleApi } from "@/lib/sample.functions";
import { inFlight } from "@/lib/live";
import { isRecord } from "@/lib/json";

export type PageId =
  | "a-home" | "a-users" | "a-prod" | "a-keys" | "a-dep" | "a-host" | "a-mgr"
  | "a-api" | "a-src" | "a-reset" | "a-set" | "a-log" | "a-acct" | "a-cp" | "a-comp" | "a-notif" | "a-price" | "a-ai";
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
  /** Reads made-up data instead of the shop server and saves nothing. */
  sample?: SampleView | null;
  go: (page: string) => void;
  children: ReactNode;
}) {
  const sendAdmin = useServerFn(adminApi);
  const sendPortal = useServerFn(portalApi);
  const sendSample = useServerFn(sampleApi);
  const navigate = useNavigate();
  const [toastState, setToastState] = useState<{ message: string; kind: "ok" | "bad" | ""; on: boolean }>({ message: "", kind: "", on: false });
  const [modal, setModal] = useState<ReactNode>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const portal = props.portal ?? false, sample = props.sample ?? null;

  const toast = useCallback((message: string, kind?: "ok" | "bad") => {
    setToastState({ message, kind: kind ?? "", on: true });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToastState((state) => ({ ...state, on: false })), 3200);
  }, []);
  const call = useCallback(
    async <T,>(method: Method, path: string, options?: { query?: Query; body?: unknown }): Promise<T> => {
      const send = portal ? sendPortal : sendAdmin;
      const write = method !== "GET";
      if (write) inFlight.count += 1;
      const data = { method, path, ...(options?.query ? { query: options.query } : {}), ...(options?.body !== undefined ? { body: options.body } : {}) };
      const result = await (sample ? sendSample({ data: { ...data, view: sample } }) : send({ data }))
        .finally(() => { if (write) inFlight.count -= 1; });
      if (result.ok) {
        const parsed: T = JSON.parse(result.json);
        return parsed;
      }
      // The server session ended (expired, password changed, signed out elsewhere, maintenance): back to sign in.
      if (result.status === 401) void navigate({ to: "/", replace: true });
      throw new ApiError(result.status, result.error);
    },
    [portal, sample, sendAdmin, sendPortal, sendSample, navigate],
  );
  const open = modal !== null;
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setModal(null); };
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";   // the page behind a pop-up stays where it was
    window.addEventListener("keydown", close);
    return () => { document.body.style.overflow = before; window.removeEventListener("keydown", close); };
  }, [open]);
  useEffect(() => {
    document.addEventListener("focusin", keepFieldInView);
    return () => document.removeEventListener("focusin", keepFieldInView);
  }, []);
  const { connected, role, go } = props;
  const value = useMemo<AdminContext>(
    () => ({ connected, role, portal, go, call, toast, openModal: setModal, closeModal: () => setModal(null) }),
    [connected, role, portal, go, call, toast],
  );

  return (
    <Context.Provider value={value}>
      {props.children}
      <div id="toast" role="status" className={`${toastState.on ? "on" : ""} ${toastState.kind}`}>{toastState.message}</div>
      <div id="modal" role="presentation" className={modal ? "" : "hide"} onClick={(event) => { if (event.target === event.currentTarget) setModal(null); }}>
        {modal ? <div className="box" role="dialog" aria-modal="true">{modal}</div> : null}
      </div>
    </Context.Provider>
  );
}

/** What was typed, once typing pauses: a search box asks the server once per word instead of once per letter. */
export function useSettled(value: string, wait = 250): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), wait);
    return () => clearTimeout(timer);
  }, [value, wait]);
  return settled;
}

/** Everything a list was asked for except the search words and the page. */
const sameList = (query: unknown) => JSON.stringify(Object.entries(isRecord(query) ? query : {}).filter(([k]) => k !== "q" && k !== "page"));

/**
 * Reads from the API server; stays idle (and shows nothing) until the server is connected.
 * `keep` leaves the rows on screen while another search or page of the same list loads. Not for a list with a "select all": its count would be the old one.
 */
export function useAdminQuery<T>(path: string, query?: Query, enabled = true, keep = false): UseQueryResult<T> {
  const { call, connected, portal } = useAdmin();
  return useQuery<T>({
    queryKey: [portal ? "portal" : "admin", path, query ?? {}],
    queryFn: () => call<T>("GET", path, query ? { query } : undefined),
    enabled: connected && enabled,
    retry: false,
    staleTime: 30000,   // revisiting a screen shows saved data at once; every write refreshes lists anyway
    placeholderData: (before, from) => (keep && from?.queryKey[1] === path && sameList(from.queryKey[2]) === sameList(query) ? before : undefined),
  });
}

/** Runs a write, refreshes every list afterwards, and reports the real outcome in a toast. `wait: false` answers as soon as the write is saved and lets the lists catch up. */
export function useAction({ wait = true }: { wait?: boolean } = {}) {
  const { toast, portal } = useAdmin();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (job: () => Promise<unknown>) => job(),
    onSuccess: async () => {
      const fresh = queryClient.invalidateQueries({ queryKey: [portal ? "portal" : "admin"] });
      if (wait) await fresh;
    },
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

const ICONS: Record<IconName, LucideIcon> = {
  key: KeyRound, save: Save, api: Plug, gear: Settings, empty: Inbox, price: Tag, deposit: CreditCard, user: User, clock: Clock3, warn: TriangleAlert, users: Users, box: Box,
  reset: RotateCcw, log: FileText, bank: Landmark, coins: Coins, check: CircleCheck, trash: Trash2, plus: Plus, cross: Ban, edit: Pencil, test: Zap, catalog: ClipboardList, wallet: Wallet,
};
export function Ei({ n }: { n: IconName; p?: boolean }) {
  const Icon = ICONS[n];
  return <span className="ei"><Icon aria-hidden="true" /></span>;
}

/** Every admin screen: its name in the menu and on the page, and one line on what it is for. */
export const ADMIN_PAGES: Record<PageId, { title: string; text: string }> = {
  "a-home": { title: "Home", text: "" },
  "a-prod": { title: "Products", text: "What your shop sells: hide products from the shop and add keys of your own (Your stock) to any product." },
  "a-price": { title: "Pricing", text: "Selling price = supplier price + your margin. A load never changes a margin." },
  "a-src": { title: "Suppliers", text: "Where products and their prices come from." },
  "a-keys": { title: "Orders and keys", text: "Orders waiting for you and every key sold." },
  "a-users": { title: "Users", text: "Balance, access and prices of each account." },
  "a-dep": { title: "Deposits", text: "Approve payments and record the ones you took by hand." },
  "a-cp": { title: "Special prices", text: "Accounts that pay a price of their own. A special price is never below your cost." },
  "a-comp": { title: "Complaints", text: "" },
  "a-notif": { title: "Send notification", text: "" },
  "a-host": { title: "Telegram bots", text: "Hosting plans, premium emojis, bot defaults and every hosted bot." },
  "a-set": { title: "Settings", text: "Shop name, money rates and maintenance." },
  "a-reset": { title: "Key reset", text: "Which products' keys a user may reset." },
  "a-api": { title: "API use", text: "How much each account calls your API." },
  "a-mgr": { title: "Managers", text: "Staff accounts that see only what you allow." },
  "a-log": { title: "Activity log", text: "Who changed what, and when." },
  "a-acct": { title: "Account and security", text: "Your password and two-step sign-in." },
  "a-ai": { title: "Assistant", text: "Ask about your shop or tell it the prices you want. It asks you to confirm before it changes anything." },
};
export function PageHead({ page }: { page: PageId }) {
  const { title, text } = ADMIN_PAGES[page];
  return <header className="page-head"><h1><PageIcon icon={PAGE_ICONS[page]} />{title}</h1>{text ? <p>{text}</p> : null}</header>;
}

export function Empty({ icon = "empty", title, children }: { icon?: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Ei n={icon} />
      <b>{title}</b>
      {children}
    </div>
  );
}

/** Loading, failure, "server not connected" and empty states for a list. */
export function ListState(props: { query: { isLoading: boolean; error: unknown; data: unknown; isPlaceholderData?: boolean }; empty: boolean; emptyTitle: string; emptyText?: ReactNode; icon?: IconName }) {
  const { connected } = useAdmin();
  if (!connected) return <Empty icon="warn" title="Server not connected">Nothing can be shown or saved until your server is deployed and its address is added.</Empty>;
  // Rows of the search or page before this one: dimmed until the new ones arrive (.list-busy in app.css). An empty one says nothing about the new search.
  if (props.query.isPlaceholderData && !props.empty) return <span className="list-busy" role="status" aria-label="Loading" />;
  if (props.query.isLoading || props.query.isPlaceholderData) return <div className="skeleton" role="status" aria-label="Loading"><i /><i /><i /></div>;
  if (props.query.error) return <Empty icon="warn" title="Could not load">{props.query.error instanceof Error ? props.query.error.message : "Try again."}</Empty>;
  if (props.empty) return <Empty icon={props.icon ?? "empty"} title={props.emptyTitle}>{props.emptyText}</Empty>;
  return null;
}

// Phone keyboards in pop-ups (owner's report 2026-12-21): the focused box is scrolled back into view once the keyboard is up.
// The no-zoom text size and the touch rule are in src/styles/app.css.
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
      <div className="modal-head">
        <h3>{title}</h3>
        <button className="x" aria-label="Close" onClick={closeModal}><X aria-hidden="true" /></button>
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
/** Shows only while switches wait to be saved. */
export function SaveSwitches({ switches }: { switches: ReturnType<typeof useSwitches> }) {
  if (!switches.count) return null;
  return (
    <div className="save-bar" data-testid="save-switches">
      <button type="button" className="btn ghost sm" disabled={switches.busy} onClick={switches.cancel}>Cancel</button>
      <button type="button" className="btn sm" disabled={switches.busy} onClick={() => void switches.save()}>{switches.busy ? "Saving…" : `Save changes (${switches.count})`}</button>
    </div>
  );
}

export function Pager({ page, total, limit, onPage }: { page: number; total: number; limit: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages <= 1) return null;
  return (
    <div className="row" style={{ margin: "10px 0" }}>
      <button className="btn ghost sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <div className="note" style={{ textAlign: "center" }}>Page {page} of {pages}</div>
      <button className="btn ghost sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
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

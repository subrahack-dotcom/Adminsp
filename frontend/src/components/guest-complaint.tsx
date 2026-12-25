import { Ic } from "@/components/icon";
import { formText } from "@/lib/json";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState, type FormEvent } from "react";
import { ThreadView } from "@/components/complaint-thread-view";
import { COMPLAINT, guestDraft, ticketLogin, type GuestKey, type GuestTicket } from "@/lib/complaints";
import { guestChat, guestStart } from "@/lib/guest-complaint.functions";
import { clearGuestKey, loadGuestKey, saveGuestKey } from "@/lib/guest-ticket-store";

const CSS = `
.gc label { display: block; margin: 12px 0 6px; color: var(--mut); font-size: 13px; font-weight: 600; }
.gc .lnk { width: 100%; margin-top: 10px; }
.gc code { color: var(--acc); font-size: 13px; overflow-wrap: anywhere; user-select: all; }
`;

/** The sign-in page's complaint window for someone without an account: start a ticket, or open an earlier one, then chat with the admin. */
export default function GuestComplaint({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const chat = useServerFn(guestChat);
  const start = useServerFn(guestStart);
  // The ticket saved in this browser is read after the first paint (it does not exist on the server render).
  const [key, setKey] = useState<GuestKey | null>(null);
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<"new" | "have">("new");
  const [error, setError] = useState("");
  useEffect(() => {
    setKey(loadGuestKey());
    setReady(true);
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const queryKey = ["guest-ticket", key?.token ?? ""];
  const ticket = useQuery({
    queryKey,
    enabled: Boolean(key),
    // A chat: the admin's answers and the solved status show up by themselves while it is open.
    refetchInterval: 12000,
    queryFn: async (): Promise<GuestTicket | null> => {
      if (!key) return null;
      const result = await chat({ data: { action: "read", token: key.token } });
      if (!result.ok) throw new Error(result.error);
      return result.ticket;
    },
  });
  function leave(message = "") {
    clearGuestKey();
    setKey(null);
    setView("new");
    setError(message);
  }
  // The saved ticket no longer exists on the server: forget it so a new one can start.
  const gone = Boolean(key) && ticket.isSuccess && ticket.data === null;
  useEffect(() => {
    if (gone) leave("Your earlier ticket was not found. You can start a new one.");
  }, [gone]);

  function remember(next: GuestKey) {
    saveGuestKey(next);
    setKey(next);
    setError("");
  }
  const startTicket = useMutation({
    mutationFn: (body: { name: string; telegram: string; phone: string; body: string }) => start({ data: body }),
    onSuccess: (result) => (result.ok ? remember({ number: result.number, token: result.token }) : setError(result.error)),
    onError: () => setError("Could not start the ticket. Please try again."),
  });
  const openTicket = useMutation({
    mutationFn: (next: GuestKey) => chat({ data: { action: "open", ...next } }).then((result) => ({ result, next })),
    onSuccess: ({ result, next }) => {
      if (!result.ok) return setError(result.error);
      queryClient.setQueryData(["guest-ticket", next.token], result.ticket);
      remember(next);
    },
    onError: () => setError("Could not open the ticket. Please try again."),
  });
  const sendMessage = useMutation({
    mutationFn: (body: string) => chat({ data: { action: "send", token: key?.token ?? "", body } }),
  });
  async function send(body: string) {
    setError("");
    try {
      const result = await sendMessage.mutateAsync(body);
      if (!result.ok) { setError(result.error); return false; }
      queryClient.setQueryData(queryKey, result.ticket);
      return true;
    } catch {
      setError("Could not send. Please try again.");
      return false;
    }
  }
  function submitNew(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const draft = guestDraft({ name: formText(form, "name"), telegram: formText(form, "telegram"), phone: formText(form, "phone"), body: formText(form, "body") });
    if (!draft.ok) return setError(draft.error);
    setError("");
    startTicket.mutate(draft.body);
  }
  function submitHave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const draft = ticketLogin({ number: formText(form, "number"), secret: formText(form, "secret") });
    if (!draft.ok) return setError(draft.error);
    setError("");
    openTicket.mutate(draft.key);
  }
  const t = ticket.data;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-(--veil) p-[10px] sm:items-center" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <style>{CSS}</style>
      <div className="gc flex max-h-[92dvh] w-full max-w-[440px] flex-col rounded-[20px] border border-border bg-card" role="dialog" aria-modal="true" aria-labelledby="gc-title">
        <div className="flex items-center gap-[10px] border-0 border-b border-solid border-border px-[16px] py-[12px]">
          <h2 id="gc-title" className="min-w-0 flex-1 text-[16px] font-bold text-foreground"><Ic n="help" /> Complain to Admin</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="x">✕</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-[14px]">
          {!ready ? null : key ? (
            t ? (
              <>
                <ThreadView thread={t} busy={sendMessage.isPending} onSend={send} onError={setError}>
                  <div className="note">Hello {t.guest_name}. Only the main admin reads this chat. Keep this window open or come back later: the admin's answer shows here.</div>
                </ThreadView>
                <TicketKey ticket={key} />
                {t.status === "closed" ? <button type="button" className="btn" onClick={() => leave()}><Ic n="plus" /> Start a new ticket</button> : null}
              </>
            ) : ticket.error ? (
              <div className="card">
                <b>Could not load your ticket</b>
                <div className="note" style={{ margin: "6px 0 10px" }}>{ticket.error.message}</div>
                <button type="button" className="btn" onClick={() => void ticket.refetch()}><Ic n="refresh" /> Try again</button>
              </div>
            ) : (
              <div className="note" style={{ textAlign: "center", padding: 20 }} role="status">Opening your ticket…</div>
            )
          ) : view === "new" ? (
            <form onSubmit={submitNew} noValidate>
              <div className="note">Were you scammed, cheated by a seller or any problem? Tell the admin here. No account needed. Only the main admin reads this.</div>
              <label htmlFor="gc-name">Your name</label>
              <input className="tx" id="gc-name" name="name" maxLength={COMPLAINT.nameMax} autoComplete="name" />
              <label htmlFor="gc-telegram">Telegram ID</label>
              <input className="tx" id="gc-telegram" name="telegram" maxLength={COMPLAINT.telegramMax} placeholder="@username or number" autoCapitalize="off" spellCheck={false} />
              <label htmlFor="gc-phone">Phone number</label>
              <input className="tx" id="gc-phone" name="phone" maxLength={COMPLAINT.phoneMax} inputMode="tel" autoComplete="tel" />
              <label htmlFor="gc-body">What happened?</label>
              <textarea className="tx" id="gc-body" name="body" maxLength={COMPLAINT.bodyMax} placeholder="Who, what you paid, when, and what went wrong." />
              <button className="btn" style={{ marginTop: 12 }} type="submit" disabled={startTicket.isPending}>{startTicket.isPending ? "Starting…" : <><Ic n="chat" /> Start ticket chat</>}</button>
              <button type="button" className="lnk" onClick={() => { setView("have"); setError(""); }}>I already have a ticket</button>
            </form>
          ) : (
            <form onSubmit={submitHave} noValidate>
              <div className="note">Enter the Ticket ID and the secret you got when you started your ticket.</div>
              <label htmlFor="gc-number">Ticket ID</label>
              <input className="tx" id="gc-number" name="number" inputMode="numeric" maxLength={13} placeholder="for example 12" />
              <label htmlFor="gc-secret">Secret</label>
              <input className="tx" id="gc-secret" name="secret" maxLength={80} placeholder="ct_…" autoCapitalize="off" autoComplete="off" spellCheck={false} />
              <button className="btn" style={{ marginTop: 12 }} type="submit" disabled={openTicket.isPending}>{openTicket.isPending ? "Opening…" : <><Ic n="ticket" /> Open my ticket</>}</button>
              <button type="button" className="lnk" onClick={() => { setView("new"); setError(""); }}>Start a new ticket instead</button>
            </form>
          )}
          <div className="mt-[10px] min-h-[16px] text-center text-[13px] text-(--bad)" role="alert">{error}</div>
        </div>
      </div>
    </div>
  );
}

/** The two things that open this chat again on another phone or browser. */
function TicketKey({ ticket }: { ticket: GuestKey }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(`Ticket ID: ${ticket.number}\nSecret: ${ticket.token}`);
      setCopied(true);
    } catch {
      setCopied(false); // copying blocked: the text below can still be selected by hand
    }
  }
  return (
    <div className="card">
      <div className="h2"><h3><Ic n="ticket" /> Your ticket details</h3><button type="button" className="tag" style={{ cursor: "pointer", background: "none", color: "var(--acc2)" }} onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</button></div>
      <div className="note">Saved in this browser. To open this chat on another phone, choose "I already have a ticket" and enter these. Do not share the secret with anyone.</div>
      <div style={{ marginTop: 8 }}>Ticket ID: <code data-testid="ticket-number">{ticket.number}</code></div>
      <div>Secret: <code data-testid="ticket-secret">{ticket.token}</code></div>
    </div>
  );
}

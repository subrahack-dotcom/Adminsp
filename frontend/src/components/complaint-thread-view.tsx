import { Ic } from "@/components/icon";
import { useState, type ReactNode } from "react";
import { when } from "@/components/admin/core";
import { COMPLAINT, messageDraft, statusLabel, ticketLabel, type ComplaintMessage, type Ticket } from "@/lib/complaints";

export type ThreadData = Ticket & { messages: ComplaintMessage[] };

/** A ticket drawn as a chat: status badge, messages, and the writing box (gone once the admin marked it solved).
 *  Used by the dashboards and by the sign-in page's guest chat; `admin` only decides whose messages sit on the right. */
export function ThreadView({ thread: t, admin = false, busy, onSend, onError, children }: {
  thread: ThreadData; admin?: boolean; busy: boolean;
  /** Sends one checked message; true empties the writing box. */
  onSend: (body: string) => Promise<boolean>;
  onError: (message: string) => void;
  children?: ReactNode;
}) {
  const [text, setText] = useState("");
  async function send() {
    const draft = messageDraft(text);
    if (!draft.ok) return onError(draft.error);
    if (await onSend(draft.body)) setText("");
  }
  return (
    <>
      <div className="card">
        <div className="h2"><h3>{ticketLabel(t)}</h3><span className={t.status === "open" ? "tag g" : "tag s"} data-testid="ticket-status">{statusLabel(t.status)}</span></div>
        {children ?? <div className="note">Chat with the main admin. Only the admin reads this.</div>}
      </div>
      <div role="log" aria-label="Messages">
        {t.messages.map((m) => {
          const mine = m.from_admin === admin;
          return (
            <div key={m.id} style={{ display: "flex", justifyContent: mine ? "flex-end" : "flex-start", marginBottom: 8 }}>
              <div className="sub" style={{ maxWidth: "86%", marginBottom: 0, ...(mine ? { borderColor: "var(--acc2)" } : {}) }}>
                <div className="note" style={{ marginBottom: 4 }}><b>{m.from_admin ? "Admin" : admin ? "User" : "You"}</b> · {when(m.created_at)}</div>
                <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 14 }}>{m.body}</div>
              </div>
            </div>
          );
        })}
      </div>
      {t.status === "open" ? (
        <div className="card">
          <textarea className="tx" aria-label="Your message" style={{ height: 70 }} maxLength={COMPLAINT.bodyMax} placeholder={admin ? "Write your answer…" : "Write to the admin…"} value={text} onChange={(e) => setText(e.target.value)} />
          <button type="button" className="btn" style={{ marginTop: 8 }} disabled={busy} onClick={() => void send()}><Ic n="send" /> Send</button>
        </div>
      ) : (
        <div className="note" style={{ textAlign: "center", padding: 12 }}>{admin ? "This chat is closed as solved. Reopen it to write again." : "The admin marked this as solved and closed the chat. Start a new chat if you still need help."}</div>
      )}
    </>
  );
}

import { useQueryClient } from "@tanstack/react-query";
import { Check, Search, Store, Tag, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { PromptInput, PromptInputFooter, PromptInputSubmit, PromptInputTextarea } from "@/components/ai-elements/prompt-input";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { Tool, ToolContent, ToolHeader, ToolInput } from "@/components/ai-elements/tool";
import { assistantEventSchema, type Proposal } from "@/lib/assistant-pricing";
import { isRecord } from "@/lib/json";
import { changeText, type MarginChange } from "@/lib/margins";
import { PageHead, useAdmin } from "./core";

type ToolStep = { id: string; name: string; label: string; state: "running" | "done" | "failed"; input?: unknown };
export type { ChatMessage };
type Offer = Proposal & { status: "waiting" | "saving" | "done" | "cancelled" | "failed"; result: string };
type ChatMessage = { id: string; role: "user" | "assistant"; text: string; tools: ToolStep[]; offers: Offer[]; error?: string };
type Status = "ready" | "submitted" | "streaming";

const TOOL_ICON: Record<string, typeof Search> = { find_products: Search, shop_info: Store, propose_price_change: Tag };
const TOOL_STATE = { running: "input-available", done: "output-available", failed: "output-error" } as const;
const STARTERS = ["Aaj ki sale aur balance ka haal batao", "Kis product par sabse kam margin hai?", "Ek product ka selling price set karna hai"];

/** What the model is told about earlier turns: its own words plus what the admin did with each change it proposed. */
export function historyOf(messages: ChatMessage[]): { role: "user" | "assistant"; text: string }[] {
  return messages.flatMap((m) => {
    const notes = m.offers.map((o) => `[Change "${o.title}": ${o.status === "done" ? `the admin CONFIRMED it. ${o.result}` : o.status === "cancelled" ? "the admin CANCELLED it; nothing changed" : o.status === "failed" ? `confirming FAILED: ${o.result}; nothing changed` : "still waiting for the admin; nothing changed yet"}]`);
    const text = [m.text.trim(), ...notes].filter(Boolean).join("\n");
    return text ? [{ role: m.role, text }] : [];
  });
}

/** The card the admin confirms: the before and after come from the shop's own sums, not from the assistant's words. */
function OfferCard({ offer, onConfirm, onCancel }: { offer: Offer; onConfirm: () => void; onCancel: () => void }) {
  const open = offer.status === "waiting" || offer.status === "saving";
  return (
    <section className="card" style={{ marginBottom: 0 }} aria-label={`Change to confirm: ${offer.title}`}>
      <h3 style={{ marginBottom: 6 }}><Tag aria-hidden="true" /> {offer.title}</h3>
      <div style={{ display: "grid", gap: 6 }}>
        {offer.lines.map((l) => (
          <div key={`${l.what}-${l.role}`} className="line" style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8 }}>
            <span><b>{l.role}</b> <span className="note">{l.what}</span></span>
            <span>{l.before} → <b>{l.after}</b> <span className="note">({l.margin})</span></span>
          </div>
        ))}
      </div>
      {offer.note ? <p className="note" style={{ marginTop: 8 }}>{offer.note}</p> : null}
      {open ? (
        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <button type="button" className="btn sm" disabled={offer.status === "saving"} onClick={onConfirm}><Check aria-hidden="true" /> {offer.status === "saving" ? "Saving…" : "Confirm"}</button>
          <button type="button" className="btn sm ghost" disabled={offer.status === "saving"} onClick={onCancel}><X aria-hidden="true" /> Cancel</button>
        </div>
      ) : (
        <p role="status" style={{ marginTop: 10 }}><span className={`tag ${offer.status === "done" ? "p" : "r"}`}>{offer.status === "done" ? "Confirmed" : offer.status === "cancelled" ? "Cancelled" : "Not saved"}</span> <span className="note">{offer.result}</span></p>
      )}
    </section>
  );
}

export function AssistantPage() {
  const { call, toast, role } = useAdmin();
  const queryClient = useQueryClient();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<Status>("ready");
  const stop = useRef<AbortController | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (status === "ready") box.current?.focus(); }, [status]);
  useEffect(() => () => stop.current?.abort(), []);

  const patch = useCallback((id: string, change: (m: ChatMessage) => ChatMessage) => setMessages((all) => all.map((m) => (m.id === id ? change(m) : m))), []);
  const patchOffer = useCallback((id: string, change: Partial<Offer>) => setMessages((all) => all.map((m) => ({ ...m, offers: m.offers.map((o) => (o.id === id ? { ...o, ...change } : o)) }))), []);

  async function send(text: string) {
    const asked = text.trim();
    if (!asked || status !== "ready") return;
    const answerId = crypto.randomUUID();
    const mine: ChatMessage = { id: crypto.randomUUID(), role: "user", text: asked, tools: [], offers: [] };
    const history = historyOf([...messages, mine]);
    setMessages((all) => [...all, mine, { id: answerId, role: "assistant", text: "", tools: [], offers: [] }]);
    setStatus("submitted");
    const abort = new AbortController();
    stop.current = abort;
    const failed = (error: string) => patch(answerId, (m) => ({ ...m, error }));
    try {
      const response = await fetch("/api/assistant", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: history }), signal: abort.signal });
      if (!response.ok || !response.body) {
        const body: unknown = await response.json().catch(() => null);
        failed(isRecord(body) && typeof body["error"] === "string" ? body["error"] : "The assistant could not answer. Try again.");
        return;
      }
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let rest = "";
      const take = (lineText: string) => {
        if (!lineText.trim()) return;
        const read = assistantEventSchema.safeParse(JSON.parse(lineText));
        if (!read.success) return;
        const event = read.data;
        setStatus("streaming");
        if (event.type === "text") patch(answerId, (m) => ({ ...m, text: m.text + event.delta }));
        else if (event.type === "tool") {
          const { type: _type, ...step } = event;
          patch(answerId, (m) => ({ ...m, tools: m.tools.some((t) => t.id === step.id) ? m.tools.map((t) => (t.id === step.id ? { ...t, state: step.state } : t)) : [...m.tools, step] }));
        } else if (event.type === "proposal") patch(answerId, (m) => ({ ...m, offers: [...m.offers, { ...event.proposal, status: "waiting", result: "" }] }));
        else if (event.type === "error") failed(event.message);
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        rest += decoder.decode(value, { stream: true });
        const lines = rest.split("\n");
        rest = lines.pop() ?? "";
        lines.forEach(take);
      }
      take(rest);
    } catch {
      if (!abort.signal.aborted) failed("The assistant could not be reached. Try again.");
    } finally {
      stop.current = null;
      setStatus("ready");
    }
  }

  async function confirm(offer: Offer) {
    patchOffer(offer.id, { status: "saving" });
    try {
      const done = await call<MarginChange>(offer.request.method, offer.request.path, { body: offer.request.body });
      const result = changeText(done).replaceAll("will get", "got").replaceAll("will go", "went");
      patchOffer(offer.id, { status: "done", result });
      toast("Saved", "ok");
      void queryClient.invalidateQueries();
    } catch (error) {
      patchOffer(offer.id, { status: "failed", result: error instanceof Error ? error.message : "It could not be saved." });
      toast("Not saved", "bad");
    }
  }

  if (role !== "admin") return <><PageHead page="a-ai" /><div className="callout"><b>Only the main admin can use the assistant</b></div></>;
  const waiting = status === "submitted" || (status === "streaming" && !messages.at(-1)?.text && !messages.at(-1)?.offers.length);
  return (
    <>
      <PageHead page="a-ai" />
      <div className="flex h-[calc(100dvh-270px)] min-h-[420px] flex-col" data-testid="assistant">
        <Conversation>
          <ConversationContent className="gap-5 px-0">
            {messages.length ? null : (
              <div className="grid justify-items-center gap-3 py-8 text-center">
                <img src="/favicon.svg" alt="" width={52} height={52} />
                <b>Your shop assistant</b>
                <p className="note" style={{ maxWidth: 360 }}>It reads your products, prices, users and deposits. For a price change it shows you a card first; nothing changes until you press Confirm.</p>
                <div className="grid gap-2">{STARTERS.map((s) => <button key={s} type="button" className="btn sm ghost" onClick={() => void send(s)}>{s}</button>)}</div>
              </div>
            )}
            {messages.map((m, index) => (
              <Message key={m.id} from={m.role}>
                {m.role === "assistant" ? m.tools.map((t) => {
                  const Icon = TOOL_ICON[t.name] ?? Search;
                  return (
                    <Tool key={t.id} defaultOpen={false} className="mb-0">
                      <ToolHeader type={`tool-${t.name}`} state={TOOL_STATE[t.state]} title={t.label} />
                      <ToolContent><div className="flex items-center gap-2 px-4 pt-3 text-sm"><Icon className="size-4" aria-hidden="true" /> {t.label}</div><ToolInput input={t.input ?? {}} /></ToolContent>
                    </Tool>
                  );
                }) : null}
                {m.text ? (
                  <MessageContent className="group-[.is-user]:bg-primary group-[.is-user]:text-primary-foreground">
                    {m.role === "assistant" ? <MessageResponse>{m.text}</MessageResponse> : m.text}
                  </MessageContent>
                ) : null}
                {m.offers.map((o) => <OfferCard key={o.id} offer={o} onConfirm={() => void confirm(o)} onCancel={() => patchOffer(o.id, { status: "cancelled", result: "Nothing was changed." })} />)}
                {m.error ? <p role="alert" className="note" style={{ color: "var(--bad)" }}>{m.error}</p> : null}
                {waiting && index === messages.length - 1 && m.role === "assistant" && !m.error ? <Shimmer>Thinking…</Shimmer> : null}
              </Message>
            ))}
          </ConversationContent>
          <ConversationScrollButton />
        </Conversation>
        <PromptInput onSubmit={(message) => { void send(message.text); }}>
          <PromptInputTextarea ref={box} aria-label="Message to the assistant" placeholder="Ask about your shop, or say the price you want…" disabled={status !== "ready"} />
          <PromptInputFooter className="justify-between">
            {messages.length ? <button type="button" className="lnk" disabled={status !== "ready"} onClick={() => setMessages([])}>New chat</button> : <span />}
            <PromptInputSubmit status={status} onStop={() => stop.current?.abort()} />
          </PromptInputFooter>
        </PromptInput>
      </div>
    </>
  );
}

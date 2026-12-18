import { useQueryClient } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { ListState, useAction, useAdmin, useAdminQuery } from "@/components/admin/core";
import { ThreadView, type ThreadData } from "@/components/complaint-thread-view";
import { COMPLAINTS_BASE } from "@/lib/complaints";

type Thread = ThreadData & { id: string };

/** One ticket as a chat for someone signed in. The same screen serves the writer and the admin. */
export function ComplaintThread({ id, admin = false, back, children }: { id: string; admin?: boolean; back: () => void; children?: (thread: Thread) => ReactNode }) {
  const { call, toast, portal } = useAdmin();
  const { run, busy } = useAction();
  const queryClient = useQueryClient();
  const thread = useAdminQuery<Thread>(`${COMPLAINTS_BASE}/${id}`);
  const t = thread.data;
  // Opening a ticket marks it read on the server, so the lists and the unread count are refreshed.
  const loaded = t?.id;
  useEffect(() => {
    if (!loaded) return;
    const scope = portal ? "portal" : "admin";
    void queryClient.invalidateQueries({ queryKey: [scope, COMPLAINTS_BASE] });
    void queryClient.invalidateQueries({ queryKey: [scope, `${COMPLAINTS_BASE}/count`] });
  }, [loaded, portal, queryClient]);
  // A chat: new messages from the other side show up by themselves while it is open.
  const { refetch } = thread;
  useEffect(() => {
    const timer = setInterval(() => void refetch(), 12000);
    return () => clearInterval(timer);
  }, [refetch]);

  const send = async (body: string) => Boolean(await run(() => call("POST", `${COMPLAINTS_BASE}/${id}/messages`, { body: { body } })));
  return (
    <>
      <button className="back" onClick={back}>‹ All chats</button>
      <ListState query={thread} empty={false} emptyTitle="" />
      {t ? (
        <ThreadView thread={t} admin={admin} busy={busy} onSend={send} onError={(message) => toast(message, "bad")}>
          {children ? children(t) : undefined}
        </ThreadView>
      ) : null}
    </>
  );
}

import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { backendFetch, backendUrl } from "@/lib/admin-backend.server";
import { adminSession, closedForMaintenance } from "@/lib/admin-session.server";
import type { AssistantEvent } from "@/lib/assistant-pricing";
import { runAssistant } from "@/lib/assistant.server";
import { jsonRecord } from "@/lib/json";
import { sameSite, tooLong } from "@/lib/request-guard";
import { GroqError, groqFailureText } from "@/lib/groq.server";

const bodySchema = z.object({ messages: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().min(1).max(12000) })).min(1).max(60) });
// More than Groq reads at once anyway; keeps one request from costing the whole day's limit.
const MAX_CHAT_CHARS = 200_000;
const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });

// The admin assistant's answer, streamed as one JSON line per event. A plain address because a server function cannot stream
// text as it is written; it checks the caller itself: the main admin's own cookie session, from this site only.
export const Route = createFileRoute("/api/assistant")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // The session cookie is sent from other sites too (the preview runs in a frame), so the page that asks must be this site.
        if (!sameSite(request)) return refuse(403, "Not allowed.");
        if (!backendUrl()) return refuse(503, "The shop server is not connected yet, so the assistant cannot answer.");
        if (!process.env["SESSION_SECRET"]) return refuse(401, "Sign in again.");
        const session = await adminSession();
        const token = session.data.token;
        if (!session.data.unlocked) return refuse(401, "Sign in again.");
        // Owner's rule: only the main admin controls the assistant (not managers, not a Secure Access view).
        if (session.data.role !== "admin" || session.data.admin) return refuse(403, "Only the main admin can use the assistant.");
        if (!token) return refuse(503, "The server is not connected yet.");
        if (await closedForMaintenance(session)) return refuse(401, "Sign in again.");
        // The cookie alone is not enough: it lives seven days in the browser. A session ended on the shop server (password changed,
        // signed out elsewhere) must not spend the owner's Groq limit, so the server is asked before anything is sent to Groq.
        const check = await backendFetch("/api/auth/session", { method: "GET", token, timeoutMs: 8000 });
        if (!check.ok) return check.status === 401 ? refuse(401, "Sign in again.") : refuse(503, "The shop server could not be reached. Try again.");
        if (jsonRecord(check.json)["role"] !== "admin") return refuse(403, "Only the main admin can use the assistant.");
        if (tooLong(request)) return refuse(413, "This chat is too long. Start a new one.");
        const parsed = bodySchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success) return refuse(400, "The message could not be read.");
        const turns = parsed.data.messages;
        if (turns.reduce((sum, turn) => sum + turn.text.length, 0) > MAX_CHAT_CHARS) return refuse(413, "This chat is too long. Start a new one.");
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const emit = (event: AssistantEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
            try {
              await runAssistant(turns, token, emit);
              emit({ type: "done" });
            } catch (error) {
              console.error("assistant failed", error instanceof GroqError ? { status: error.status, message: error.message } : error);
              const message = groqFailureText(error);
              emit({ type: "error", message });
            }
            controller.close();
          },
        });
        return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "private, no-store" } });
      },
    },
  },
});

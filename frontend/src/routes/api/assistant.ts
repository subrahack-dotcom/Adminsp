import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { adminSession, closedForMaintenance } from "@/lib/admin-session.server";
import type { AssistantEvent } from "@/lib/assistant-pricing";
import { runAssistant } from "@/lib/assistant.server";
import { GroqError, groqFailureText } from "@/lib/groq.server";

const bodySchema = z.object({ messages: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().min(1).max(12000) })).min(1).max(60) });
const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });

// The admin assistant's answer, streamed as one JSON line per event. A plain address because a server function cannot stream
// text as it is written; it checks the caller itself: the main admin's own cookie session, from this site only.
export const Route = createFileRoute("/api/assistant")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // The session cookie is sent from other sites too (the preview runs in a frame), so the page that asks must be this site.
        const origin = request.headers.get("origin");
        if (!origin || new URL(origin).host !== new URL(request.url).host) return refuse(403, "Not allowed.");
        if (!process.env["SESSION_SECRET"]) return refuse(401, "Sign in again.");
        const session = await adminSession();
        const token = session.data.token;
        if (!session.data.unlocked) return refuse(401, "Sign in again.");
        // Owner's rule: only the main admin controls the assistant (not managers, not a Secure Access view).
        if (session.data.role !== "admin" || session.data.admin) return refuse(403, "Only the main admin can use the assistant.");
        if (!token) return refuse(503, "The server is not connected yet.");
        if (await closedForMaintenance(session)) return refuse(401, "Sign in again.");
        const parsed = bodySchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success) return refuse(400, "The message could not be read.");
        const turns = parsed.data.messages;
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

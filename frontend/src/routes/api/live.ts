import { createFileRoute } from "@tanstack/react-router";
import { readLive } from "@/lib/admin-session.server";

// A plain address instead of a server function: a page opened before a release must still be able to ask the new one.
// Answers only "signed in or not" and the release id, for the caller's own cookie.
export const Route = createFileRoute("/api/live")({
  server: {
    handlers: {
      GET: async () => Response.json(await readLive(), { headers: { "Cache-Control": "private, no-store" } }),
    },
  },
});

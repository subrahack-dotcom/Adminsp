// Webhook server: Telegram posts every message and button press to POST /webhook.
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

import { handleUpdate } from "./bot";

const PORT = Number(process.env["PORT"] ?? 3000);
const SECRET = process.env["WEBHOOK_SECRET"] ?? "";
if (!SECRET) throw new Error("Set WEBHOOK_SECRET (see .env.example)");
const MAX_BODY = 1_000_000;

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const server = createServer((req, res) => {
  const reply = (status: number, body: string) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(body);
  };
  const path = (req.url ?? "").split("?")[0];
  if (req.method === "GET" && path === "/health") return reply(200, '{"ok":true}');
  if (req.method !== "POST" || path !== "/webhook") return reply(404, '{"error":"Not found"}');

  // Only Telegram knows the secret registered with the webhook.
  const header = req.headers["x-telegram-bot-api-secret-token"];
  if (typeof header !== "string" || !safeEqual(header, SECRET)) return reply(401, '{"error":"Unauthorized"}');

  const chunks: Buffer[] = [];
  let size = 0;
  req.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_BODY) req.destroy();
    else chunks.push(chunk);
  });
  req.on("end", () => {
    let update: unknown;
    try {
      update = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return reply(400, '{"error":"Bad request"}');
    }
    if (!update || typeof update !== "object") return reply(400, '{"error":"Bad request"}');
    handleUpdate(update as Parameters<typeof handleUpdate>[0])
      // Answer 200 even on failure: Telegram would otherwise resend the same update for hours.
      .catch((error: unknown) => console.error("Telegram update failed", error))
      .finally(() => reply(200, '{"ok":true}'));
  });
});

server.listen(PORT, () => console.log(`Bot webhook listening on port ${PORT}`));

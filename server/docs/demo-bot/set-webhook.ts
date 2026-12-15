// Points the bot at this server: npm run set-webhook
import { tg } from "./telegram";

const base = (process.env["PUBLIC_URL"] ?? "").replace(/\/+$/, "");
const secret = process.env["WEBHOOK_SECRET"] ?? "";
if (!base.startsWith("https://")) throw new Error("Set PUBLIC_URL to the https address of this server");
if (!secret) throw new Error("Set WEBHOOK_SECRET");

await tg("setWebhook", { url: `${base}/webhook`, secret_token: secret, allowed_updates: ["message", "callback_query"] });
console.log("Webhook set:", await tg("getWebhookInfo", {}));

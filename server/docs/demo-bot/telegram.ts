// Telegram Bot API calls.
const API_URL = (process.env["TELEGRAM_API_URL"] ?? "https://api.telegram.org").replace(/\/+$/, "");

export type ButtonColor = "success" | "primary" | "danger";
export type Button =
  | { text: string; callback_data: string; style?: ButtonColor }
  | { text: string; url: string; style?: ButtonColor };
export type Keyboard = Button[][];

async function call(method: string, body: Record<string, unknown>): Promise<{ ok: boolean; status: number; text: string }> {
  const token = process.env["BOT_TOKEN"];
  if (!token) throw new Error("BOT_TOKEN is not configured");
  const res = await fetch(`${API_URL}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

/** Removes button colours, for Telegram versions that reject the `style` field. */
export function stripStyles(body: Record<string, unknown>): Record<string, unknown> | null {
  const markup = body["reply_markup"] as { inline_keyboard?: Keyboard } | undefined;
  const rows = markup?.inline_keyboard;
  if (!rows || !rows.some((row) => row.some((btn) => btn.style))) return null;
  const plain = rows.map((row) =>
    row.map((btn) => {
      const { style: _style, ...rest } = btn;
      return rest;
    }),
  );
  return { ...body, reply_markup: { ...markup, inline_keyboard: plain } };
}

/** Calls a Bot API method and returns its `result`. Returns null when an edit changed nothing. */
export async function tg<T = unknown>(method: string, body: Record<string, unknown>): Promise<T | null> {
  let res = await call(method, body);
  if (!res.ok && res.status === 400 && !res.text.includes("message is not modified")) {
    // Coloured buttons need a recent Bot API; retry once with plain buttons.
    const plain = stripStyles(body);
    if (plain && /style|BUTTON|reply_markup|parse/i.test(res.text)) res = await call(method, plain);
  }
  if (!res.ok) {
    // Editing a message to identical content is harmless.
    if (res.text.includes("message is not modified")) return null;
    console.error(`Telegram ${method} failed [${res.status}]: ${res.text}`);
    throw new Error(`Telegram ${method} failed [${res.status}]: ${res.text}`);
  }
  const parsed = JSON.parse(res.text) as { ok?: boolean; result?: T; description?: string };
  if (parsed.ok === false) throw new Error(`Telegram ${method} failed: ${parsed.description ?? "unknown error"}`);
  return parsed.result ?? null;
}

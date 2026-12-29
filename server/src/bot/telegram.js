// Telegram Bot API calls for one hosted bot. Errors never contain the bot token.
import { telegramDispatcher } from '../net.js';
export class TelegramError extends Error {
  constructor(method, status, description) { super(`Telegram ${method} failed: ${description || status || 'no answer'}`); this.status = status; this.description = description ?? ''; }
}

// Removes button colours and icons, for Telegram versions that reject them.
export function stripStyles(body) {
  const rows = body?.reply_markup?.inline_keyboard;
  if (!rows || !rows.some(row => row.some(b => b.style || b.icon_custom_emoji_id))) return null;
  return { ...body, reply_markup: { ...body.reply_markup, inline_keyboard: rows.map(row => row.map(({ style, icon_custom_emoji_id, ...rest }) => rest)) } };
}

// Removes only the premium emoji icons: a bot Telegram does not let use them keeps its button colours.
export function stripIcons(body) {
  const rows = body?.reply_markup?.inline_keyboard;
  if (!rows || !rows.some(row => row.some(b => b.icon_custom_emoji_id))) return null;
  return { ...body, reply_markup: { ...body.reply_markup, inline_keyboard: rows.map(row => row.map(({ icon_custom_emoji_id, ...rest }) => rest)) } };
}

// A picture given as bytes (`photo`) is uploaded as a form; everything else goes as JSON.
function payload(body) {
  if (!(body?.photo instanceof Uint8Array)) return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const form = new FormData();
  for (const [key, value] of Object.entries(body)) {
    // A JPEG starts with FF D8 (the role banners); everything else here is a PNG (the payment QR).
    if (key === 'photo') { const jpg = value[0] === 0xff && value[1] === 0xd8; form.append(key, new Blob([value], { type: jpg ? 'image/jpeg' : 'image/png' }), jpg ? 'photo.jpg' : 'qr.png'); }
    else form.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  return { body: form };
}

async function call(fetcher, token, method, body) {
  let response;
  try {
    // Node's own fetch gets the long-lived Telegram connection; a stand-in fetcher (tests) is called as before.
    const dispatcher = fetcher === globalThis.fetch ? telegramDispatcher() : null;
    response = await fetcher(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', ...payload(body), signal: AbortSignal.timeout(10000), ...(dispatcher ? { dispatcher } : {}) });
  } catch { throw new TelegramError(method, 0, 'could not reach Telegram'); }
  const data = await response.json().catch(() => null);
  return { ok: Boolean(data?.ok), status: Number(data?.error_code ?? response.status ?? 0), description: String(data?.description ?? ''), result: data?.result ?? null };
}

// Calls a Bot API method and returns its result. Returns null when an edit changed nothing.
// `fallback` is the same request as it was before premium emojis were put in by themselves (auto-emojis.js): when Telegram refuses
// `body`, that one is sent first, so a button keeps its normal emoji. `onFallback` hears that the fallback is what went through.
export async function tg(fetcher, token, method, body = {}, { fallback = null, onFallback = null } = {}) {
  let res = await call(fetcher, token, method, body);
  if (!res.ok && res.status === 400 && !res.description.includes('message is not modified')) {
    const base = fallback ?? body;
    for (const plain of [fallback, stripIcons(base), stripStyles(base)]) {
      if (!plain) continue;
      res = await call(fetcher, token, method, plain);
      if (res.ok && plain === fallback) onFallback?.();
      if (res.ok || res.status !== 400 || res.description.includes('message is not modified')) break;
    }
  }
  if (!res.ok) {
    if (res.description.includes('message is not modified')) return null;
    throw new TelegramError(method, res.status, res.description);
  }
  return res.result;
}

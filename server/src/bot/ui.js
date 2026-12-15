// Buttons and message sending shared by every screen of the hosted bot.
const btn = style => (text, data, extra = {}) => ({ text, callback_data: data, style, ...extra });
export const green = btn('success');
export const blue = btn('primary');
export const red = btn('danger');
export const BACK_MENU = [red('Back', 'menu')];

// The bot's own admin is the Telegram account its buyer gave when hosting it.
export const isAdmin = ctx => Boolean(ctx.bot.admin_telegram_id) && String(ctx.user.tg_user_id) === String(ctx.bot.admin_telegram_id);

export const message = (ctx, text, keyboard) => ({ chat_id: ctx.chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true },
  ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) });
export const send = (ctx, text, keyboard) => ctx.tg('sendMessage', message(ctx, text, keyboard));
// Edits the current menu bubble; falls back to a new message when it cannot be edited.
export async function show(ctx, text, keyboard) {
  if (ctx.messageId !== undefined) {
    try { await ctx.tg('editMessageText', { ...message(ctx, text, keyboard), message_id: ctx.messageId }); return; } catch { /* too old or not a text bubble */ }
  }
  await send(ctx, text, keyboard);
}

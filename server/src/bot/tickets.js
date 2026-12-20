// Support tickets inside a hosted bot, as in the owner's demo bot: the customer opens a ticket and types,
// the bot's own admin gets it in Telegram and answers by replying to it (or with the Reply button).
import { randomInt } from 'node:crypto';
import { logEvent } from '../routes/bot-shop.js';
import { DIVIDER, escapeHtml, header, istDay } from './format.js';
import { ownerIds } from './owners.js';
import { BACK_MENU, blue, red, send, show } from './ui.js';

export const TICKET_ID = /TKT-[A-Z0-9]{6}/;
export const isTicketId = id => /^TKT-[A-Z0-9]{6}$/.test(String(id));
const MAX_TEXT = 3000;
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newId = () => `TKT-${Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join('')}`;
const ticketOf = async (ctx, id) => (isTicketId(id) ? (await ctx.pool.query('SELECT * FROM bot_tickets WHERE bot_id=$1 AND id=$2', [ctx.bot.id, id])).rows[0] : undefined);

export async function openTicket(ctx) {
  // A ticket opened earlier and never written in is used again, so pressing the button many times makes one ticket.
  let id = (await ctx.pool.query(`SELECT t.id FROM bot_tickets t WHERE t.bot_id=$1 AND t.tg_user_id=$2 AND t.status='open'
    AND NOT EXISTS (SELECT 1 FROM bot_ticket_messages m WHERE m.bot_id=t.bot_id AND m.ticket_id=t.id) ORDER BY t.created_at DESC LIMIT 1`, [ctx.bot.id, ctx.user.tg_user_id])).rows[0]?.id;
  for (let tries = 0; !id && tries < 5; tries += 1) {
    const made = await ctx.pool.query('INSERT INTO bot_tickets(bot_id,id,tg_user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id', [ctx.bot.id, newId(), ctx.user.tg_user_id]);
    id = made.rows[0]?.id;
  }
  if (!id) return send(ctx, '❌ The ticket could not be opened. Please try again.', [BACK_MENU]);
  // Typing goes to the newest open ticket, so this one must be the newest.
  await ctx.pool.query('UPDATE bot_tickets SET created_at=now() WHERE bot_id=$1 AND id=$2', [ctx.bot.id, id]);
  const text = ['🎫 <b>TICKET CREATED</b> 🎫', DIVIDER, '', `🆔 Ticket ID: <code>${id}</code>`, '', '✍️ Type your message or problem now.', '',
    'Our admin will receive it instantly and reply to you right here.'].join('\n');
  return send(ctx, text, [BACK_MENU]);
}

export const latestOpenTicket = async ctx => (await ctx.pool.query("SELECT id FROM bot_tickets WHERE bot_id=$1 AND tg_user_id=$2 AND status='open' ORDER BY created_at DESC,id LIMIT 1",
  [ctx.bot.id, ctx.user.tg_user_id])).rows[0]?.id;

const adminButtons = id => [[blue('Reply', `tkr:${id}`), red('Close Ticket', `tkc:${id}`)]];

// A customer's message in their ticket: saved, then passed to the bot's admin in Telegram.
export async function ticketMessage(ctx, ticketId, text) {
  const body = text.slice(0, MAX_TEXT);
  await ctx.pool.query('INSERT INTO bot_ticket_messages(bot_id,ticket_id,body) VALUES ($1,$2,$3)', [ctx.bot.id, ticketId, body]);
  // Every owner of the bot gets it; it counts as delivered when at least one of them did.
  let delivered = false;
  for (const owner of ownerIds(ctx.bot)) {
    try {
      await ctx.tg('sendMessage', { chat_id: Number(owner), parse_mode: 'HTML', reply_markup: { inline_keyboard: adminButtons(ticketId) },
        text: [`🎫 <b>${ticketId}</b>`, `👤 ${escapeHtml(ctx.user.name)} (<code>${ctx.user.tg_user_id}</code>)`, '', escapeHtml(body), '', '<i>Reply to this message to answer.</i>'].join('\n') });
      delivered = true;
    } catch { /* told to both sides below */ }
  }
  if (!delivered) await logEvent(ctx.pool, ctx.bot.id, `Support ticket ${ticketId} could not reach the bot admin in Telegram. The admin must open the bot and press Start once.`);
  return send(ctx, delivered ? '✅ Message sent to admin.' : '⚠️ Ticket saved, but admin delivery failed. Please contact support or try again.');
}

// The admin's answer: saved, then sent to the customer who owns the ticket. Answering opens a closed ticket again.
export async function adminReply(ctx, ticketId, text) {
  const ticket = await ticketOf(ctx, ticketId);
  if (!ticket) return send(ctx, '❌ That ticket was not found.');
  const body = text.slice(0, MAX_TEXT);
  await ctx.pool.query('INSERT INTO bot_ticket_messages(bot_id,ticket_id,from_admin,body) VALUES ($1,$2,true,$3)', [ctx.bot.id, ticket.id, body]);
  await ctx.pool.query("UPDATE bot_tickets SET status='open' WHERE bot_id=$1 AND id=$2", [ctx.bot.id, ticket.id]);
  try {
    await ctx.tg('sendMessage', { chat_id: Number(ticket.tg_user_id), parse_mode: 'HTML',
      text: [`💬 <b>Admin reply</b> · <code>${ticket.id}</code>`, DIVIDER, '', escapeHtml(body), '', '<i>Type a message here to answer.</i>'].join('\n') });
  } catch { return send(ctx, `⚠️ Reply saved, but it could not be delivered (${ticket.id}). The customer may have blocked the bot.`); }
  return send(ctx, `✅ Reply sent (${ticket.id}).`);
}

export async function replyPrompt(ctx, ticketId) {
  const ticket = await ticketOf(ctx, ticketId);
  if (!ticket) return send(ctx, '❌ That ticket was not found.');
  return send(ctx, `✍️ Type your reply for <code>${ticket.id}</code>:`, [[red('Cancel', 'admt')]]);
}

export async function closeTicket(ctx, ticketId) {
  const closed = (await ctx.pool.query("UPDATE bot_tickets SET status='closed' WHERE bot_id=$1 AND id=$2 AND status='open' RETURNING id,tg_user_id", [ctx.bot.id, isTicketId(ticketId) ? ticketId : ''])).rows[0];
  if (closed) {
    await ctx.tg('sendMessage', { chat_id: Number(closed.tg_user_id), parse_mode: 'HTML',
      text: `✅ Your ticket <code>${closed.id}</code> was closed. You can open a new one any time from Support.` }).catch(() => {});
    await send(ctx, `✅ Ticket ${closed.id} closed.`);
  }
  return ticketsScreen(ctx, true);
}

// Admin: the open tickets of this bot, newest first.
export async function ticketsScreen(ctx, fresh = false) {
  const rows = (await ctx.pool.query(`SELECT t.id,t.tg_user_id,COALESCE(u.name,'') AS name,
    (SELECT m.body FROM bot_ticket_messages m WHERE m.bot_id=t.bot_id AND m.ticket_id=t.id AND NOT m.from_admin ORDER BY m.id DESC LIMIT 1) AS last
    FROM bot_tickets t LEFT JOIN bot_users u ON u.bot_id=t.bot_id AND u.tg_user_id=t.tg_user_id
    WHERE t.bot_id=$1 AND t.status='open' AND EXISTS (SELECT 1 FROM bot_ticket_messages m WHERE m.bot_id=t.bot_id AND m.ticket_id=t.id)
    ORDER BY t.created_at DESC,t.id LIMIT 10`, [ctx.bot.id])).rows;
  const lines = [header('🎫', 'OPEN TICKETS'), ''];
  if (!rows.length) lines.push('No open tickets.');
  for (const r of rows) lines.push(`— <b>${r.id}</b> · ${escapeHtml(r.name || 'User')} (<code>${r.tg_user_id}</code>)`, `   ${escapeHtml(String(r.last ?? '').replace(/\s+/g, ' ').slice(0, 80))}`);
  const keyboard = rows.map(r => [blue(r.id, `tkv:${r.id}`)]);
  keyboard.push([red('Back', 'adm')]);
  return fresh ? send(ctx, lines.join('\n'), keyboard) : show(ctx, lines.join('\n'), keyboard);
}

// Admin: one ticket with its latest messages.
export async function ticketView(ctx, ticketId) {
  const ticket = await ticketOf(ctx, ticketId);
  if (!ticket) return ticketsScreen(ctx);
  const user = (await ctx.pool.query('SELECT name FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [ctx.bot.id, ticket.tg_user_id])).rows[0];
  const messages = (await ctx.pool.query('SELECT from_admin,body,created_at FROM bot_ticket_messages WHERE bot_id=$1 AND ticket_id=$2 ORDER BY id DESC LIMIT 6', [ctx.bot.id, ticket.id])).rows.reverse();
  const text = [header('🎫', ticket.id), `👤 ${escapeHtml(user?.name || 'User')} (<code>${ticket.tg_user_id}</code>)`, `📌 Status: ${ticket.status === 'open' ? 'Open' : 'Closed'} · ${istDay(ticket.created_at)}`, '',
    ...messages.map(m => `${m.from_admin ? '🛡️ <b>Admin</b>' : '👤 <b>Customer</b>'}: ${escapeHtml(m.body.slice(0, 500))}`)].join('\n');
  return show(ctx, text, [[blue('Reply', `tkr:${ticket.id}`), ...(ticket.status === 'open' ? [red('Close Ticket', `tkc:${ticket.id}`)] : [])], [red('Back', 'admt')]]);
}

// The admin menu inside a hosted bot. Only the bot's own admin (the Telegram ID its buyer gave) reaches it:
// customer details, adding to or cutting a customer's wallet, a broadcast to every customer, a message to one customer, and support tickets.
import { randomUUID } from 'node:crypto';
import { transaction } from '../db/pool.js';
import { logEvent } from '../routes/bot-shop.js';
import { emojiList } from './emojis.js';
import { escapeHtml, header, istDay, rupees } from './format.js';
import { richHtml } from './rich-text.js';
import { TICKET_ID, adminReply, closeTicket, isTicketId, replyPrompt, ticketView, ticketsScreen } from './tickets.js';
import { TelegramError } from './telegram.js';
import { BACK_MENU, blue, green, red, send, show } from './ui.js';

export const ADMIN_ACTIONS = new Set(['adm', 'admu', 'adu', 'auh', 'aba', 'abc', 'abk', 'admb', 'abs', 'abx', 'admm', 'amu', 'ams', 'aem', 'admt', 'tkv', 'tkr', 'tkc']);
const MAX_WALLET_PAISE = 99999999999;
const MAX_CHANGE_PAISE = 999999900;   // the same limit as the website: ₹99,99,999 at a time
const isUserId = v => /^\d{1,15}$/.test(String(v));

// What the bot waits for the admin to type after a button ('' = nothing).
export function adminWait(action, arg) {
  if (action === 'admu') return 'adm_user';
  if (action === 'admb') return 'adm_bc';
  if (action === 'admm') return 'adm_mu';
  if (action === 'amu' && isUserId(arg)) return `amu:${arg}`;
  if ((action === 'aba' || action === 'abc') && isUserId(arg)) return `${action}:${arg}`;
  if (action === 'tkr' && isTicketId(arg)) return `tkr:${arg}`;
  return '';
}
const setWait = (ctx, state) => ctx.pool.query('UPDATE bot_users SET input_state=$3 WHERE bot_id=$1 AND tg_user_id=$2', [ctx.bot.id, ctx.user.tg_user_id, state]);

// A typed amount for a wallet change: rupees with up to two decimals, above zero.
export function parseChangePaise(text) {
  const t = String(text ?? '').trim().replace(/^₹/, '');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) return null;
  const paise = Math.round(Number(t) * 100);
  return paise > 0 && paise <= MAX_CHANGE_PAISE ? paise : null;
}

// Changes one customer's wallet by `delta` paise. It never goes below zero, and it applies only while the wallet
// still holds `expected`, so pressing Confirm twice cannot change it twice.
export async function changeWallet(pool, botId, uid, delta, expected) {
  return transaction(pool, async client => {
    const user = (await client.query('SELECT wallet_paise FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2 FOR UPDATE', [botId, uid])).rows[0];
    if (!user) return { problem: 'missing' };
    const wallet = Number(user.wallet_paise); const next = wallet + delta;
    if (wallet !== expected) return { problem: 'changed', wallet };
    if (next < 0) return { problem: 'low', wallet };
    if (next > MAX_WALLET_PAISE) return { problem: 'high', wallet };
    await client.query('UPDATE bot_users SET wallet_paise=$3 WHERE bot_id=$1 AND tg_user_id=$2', [botId, uid, next]);
    await logEvent(client, botId, `Wallet of user ${uid} changed by ₹${(delta / 100).toFixed(2)} by the bot admin in Telegram`);
    return { wallet: next };
  });
}

async function adminPanel(ctx, fresh = false) {
  const s = (await ctx.pool.query(`SELECT (SELECT count(*) FROM bot_users WHERE bot_id=$1) AS users,
    (SELECT COALESCE(sum(wallet_paise),0) FROM bot_users WHERE bot_id=$1) AS wallets,
    (SELECT count(*) FROM bot_orders WHERE bot_id=$1) AS orders,
    (SELECT count(*) FROM bot_tickets t WHERE t.bot_id=$1 AND t.status='open' AND EXISTS (SELECT 1 FROM bot_ticket_messages m WHERE m.bot_id=t.bot_id AND m.ticket_id=t.id)) AS tickets`, [ctx.bot.id])).rows[0];
  const text = [header('👑', 'ADMIN PANEL'), '', `— 👥 Customers: ${Number(s.users)}`, `— 💼 Wallets total: ${rupees(s.wallets)}`, `— 📦 Orders: ${Number(s.orders)}`, `— 🎫 Open tickets: ${Number(s.tickets)}`, '',
    'Choose what to do:'].join('\n');
  const keyboard = [[blue('Find User', 'admu')], [blue('Broadcast', 'admb')], [blue('Message User', 'admm')], [blue('Saved Emojis', 'aem')], [blue(`Open Tickets (${Number(s.tickets)})`, 'admt')], BACK_MENU];
  return fresh ? send(ctx, text, keyboard) : show(ctx, text, keyboard);
}

const findUser = async (ctx, uid) => (isUserId(uid) ? (await ctx.pool.query('SELECT * FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [ctx.bot.id, uid])).rows[0] : undefined);

async function userCard(ctx, user, fresh = false) {
  const s = (await ctx.pool.query(`SELECT (SELECT count(*) FROM bot_orders WHERE bot_id=$1 AND tg_user_id=$2) AS orders,
    (SELECT COALESCE(sum(price_paise),0) FROM bot_orders WHERE bot_id=$1 AND tg_user_id=$2) AS spent,
    (SELECT COALESCE(sum(amount_paise),0) FROM bot_deposits WHERE bot_id=$1 AND tg_user_id=$2 AND status='paid') AS deposited`, [ctx.bot.id, user.tg_user_id])).rows[0];
  const text = [header('👤', 'USER DETAILS'), `— 🆔 ID: <code>${user.tg_user_id}</code>`, `— 📛 Name: ${escapeHtml(user.name)}`, `— 🔗 Username: ${user.username ? `@${escapeHtml(user.username)}` : '—'}`, ...(user.phone ? [`— 📞 Phone: <code>${escapeHtml(user.phone)}</code>`] : []),
    `— 💼 Balance: ${rupees(user.wallet_paise)}`, `— 🎁 Ref Balance: ${rupees(user.ref_balance_paise)}`, `— 📦 Orders: ${Number(s.orders)}`, `— 💎 Lifetime spent: ${rupees(s.spent)}`,
    `— 📥 Total deposited: ${rupees(s.deposited)}`, `— 📅 Joined: ${istDay(user.created_at)} IST`, '', `${user.is_reseller ? '💎 Reseller' : '👤 Standard'} · ${user.is_banned ? '🚫 Blocked' : '✅ Active'}`].join('\n');
  const keyboard = [[green('Add Balance', `aba:${user.tg_user_id}`), red('Cut Balance', `abc:${user.tg_user_id}`)], [blue('Orders & Wallet History', `auh:${user.tg_user_id}`)], [blue('Message This User', `amu:${user.tg_user_id}`)], [blue('Find Another User', 'admu')], [red('Back', 'adm')]];
  return fresh ? send(ctx, text, keyboard) : show(ctx, text, keyboard);
}

// Everything one customer bought and every line of their wallet, newest first: status, how it was paid, the old bot's order number and the key.
async function userHistory(ctx, user) {
  const args = [ctx.bot.id, user.tg_user_id];
  const bought = (await ctx.pool.query(`SELECT p.item,p.price_paise,p.status,p.paid_by,p.old_ref,p.old_note,p.key_text,p.created_at,(SELECT o.order_no FROM bot_orders o WHERE o.id=p.id) AS order_no
    FROM bot_purchases p WHERE p.bot_id=$1 AND p.tg_user_id=$2 ORDER BY p.created_at DESC,p.id LIMIT 8`, args)).rows;
  const wallet = (await ctx.pool.query('SELECT delta_paise,note,created_at FROM bot_wallet_lines WHERE bot_id=$1 AND tg_user_id=$2 ORDER BY created_at DESC,id LIMIT 10', args)).rows;
  const count = (await ctx.pool.query('SELECT (SELECT count(*) FROM bot_purchases WHERE bot_id=$1 AND tg_user_id=$2) AS bought,(SELECT count(*) FROM bot_wallet_lines WHERE bot_id=$1 AND tg_user_id=$2) AS wallet', args)).rows[0];
  const state = { completed: '✅ Delivered', refunded: '↩️ Refunded', pending: '⏳ Pending' };
  const lines = [header('🧾', 'ORDERS & WALLET'), `👤 ${escapeHtml(user.name)} (<code>${user.tg_user_id}</code>)`, '', `<b>Orders</b> (${Number(count.bought)}, newest first)`];
  if (!bought.length) lines.push('No orders.');
  for (const p of bought) lines.push(`— ${p.order_no ? `<b>#${p.order_no}</b> · ` : ''}${istDay(p.created_at)} · ${escapeHtml(p.item.toUpperCase())} · ${rupees(p.price_paise)}`,
    `   ${state[p.status] ?? p.status} · ${p.paid_by === 'upi' ? 'UPI' : 'Wallet'}${p.old_ref ? ` · <code>${escapeHtml(p.old_ref)}</code>` : ''}`,
    ...(p.key_text ? [`   <code>${escapeHtml(p.key_text.slice(0, 200))}</code>`] : []), ...(p.old_note ? [`   <i>${escapeHtml(p.old_note.slice(0, 120))}</i>`] : []));
  lines.push('', `<b>Wallet lines</b> (${Number(count.wallet)}, newest first)`);
  if (!wallet.length) lines.push('No wallet lines.');
  for (const w of wallet) lines.push(`— ${istDay(w.created_at)} · ${Number(w.delta_paise) < 0 ? '−' : '+'}${rupees(Math.abs(Number(w.delta_paise)))} · ${escapeHtml(w.note.slice(0, 80) || 'Wallet change')}`);
  return show(ctx, lines.join('\n'), [[blue('User Details', `adu:${user.tg_user_id}`)], [red('Back', 'adm')]]);
}

// The customer a typed Telegram ID (numbers) or @username names, if this bot has one.
async function lookUp(ctx, text) {
  const id = text.replace(/^@/, '');
  if (isUserId(text)) return findUser(ctx, text);
  if (/^\w{4,64}$/.test(id)) return (await ctx.pool.query('SELECT * FROM bot_users WHERE bot_id=$1 AND lower(username)=lower($2) ORDER BY created_at LIMIT 1', [ctx.bot.id, id])).rows[0];
  return undefined;
}

async function userTyped(ctx, text) {
  const user = await lookUp(ctx, text);
  if (user) return userCard(ctx, user, true);
  await setWait(ctx, 'adm_user');
  return send(ctx, '❌ No customer of this bot matches that. Send their Telegram ID (numbers) or @username:', [[red('Cancel', 'adm')]]);
}

async function amountPrompt(ctx, kind, uid) {
  const user = await findUser(ctx, uid);
  if (!user) return adminPanel(ctx);
  const what = kind === 'aba' ? 'add to' : 'cut from';
  return send(ctx, `✍️ Send the amount in INR to ${what} <b>${escapeHtml(user.name || 'this user')}</b>'s wallet (now ${rupees(user.wallet_paise)}):`, [[red('Cancel', `adu:${uid}`)]]);
}

// Money changes here, so the admin sees the result first and confirms it.
async function amountTyped(ctx, kind, uid, text) {
  const user = await findUser(ctx, uid);
  if (!user) return adminPanel(ctx, true);
  const cancel = [[red('Cancel', `adu:${uid}`)]];
  const paise = parseChangePaise(text);
  const delta = kind === 'aba' ? paise : -paise;
  const wallet = Number(user.wallet_paise);
  let problem = '';
  if (paise === null) problem = '❌ Send a valid amount in INR, for example <code>150</code>.';
  else if (wallet + delta < 0) problem = `❌ This user has only ${rupees(wallet)}. Send a smaller amount.`;
  else if (wallet + delta > MAX_WALLET_PAISE) problem = '❌ That is above the wallet limit. Send a smaller amount.';
  if (problem) { await setWait(ctx, `${kind}:${uid}`); return send(ctx, problem, cancel); }
  const text2 = [header('💼', 'CONFIRM BALANCE CHANGE'), '', `— 👤 ${escapeHtml(user.name)} (<code>${uid}</code>)`, `— ${delta > 0 ? '➕ Add' : '➖ Cut'}: <b>${rupees(paise)}</b>`,
    `— 💰 Now: ${rupees(wallet)}`, `— 💼 After: <b>${rupees(wallet + delta)}</b>`].join('\n');
  return send(ctx, text2, [[green('Confirm', `abk:${uid}:${delta}:${wallet}`)], ...cancel]);
}

async function amountConfirmed(ctx, arg) {
  const [uid, delta, expected] = arg.split(':');
  if (!isUserId(uid) || !/^-?\d{1,10}$/.test(delta ?? '') || !/^\d{1,11}$/.test(expected ?? '') || Number(delta) === 0 || Math.abs(Number(delta)) > MAX_CHANGE_PAISE) return adminPanel(ctx);
  const done = await changeWallet(ctx.pool, ctx.bot.id, uid, Number(delta), Number(expected));
  const back = [[blue('User Details', `adu:${uid}`)], [red('Back', 'adm')]];
  if (done.problem === 'missing') return adminPanel(ctx);
  if (done.problem) {
    const why = { changed: 'The balance changed in the meantime, so nothing was done. Check it and try again.', low: 'This user does not have that much balance.', high: 'That is above the wallet limit.' }[done.problem];
    return show(ctx, [header('❌', 'BALANCE NOT CHANGED'), '', why, `— 💰 Balance: ${rupees(done.wallet)}`].join('\n'), back);
  }
  const text = [header('✅', 'BALANCE UPDATED'), '', `— 🆔 User: <code>${uid}</code>`, `— ${Number(delta) > 0 ? '➕ Added' : '➖ Cut'}: <b>${rupees(Math.abs(Number(delta)))}</b>`, `— 💼 New balance: <b>${rupees(done.wallet)}</b>`].join('\n');
  return show(ctx, text, back);
}

/* ───────────── broadcast ───────────── */

const audience = async ctx => Number((await ctx.pool.query('SELECT count(*) AS total FROM bot_users WHERE bot_id=$1 AND is_banned=false', [ctx.bot.id])).rows[0].total);
const sendingNow = async ctx => (await ctx.pool.query("SELECT total,sent FROM bot_broadcasts WHERE bot_id=$1 AND state='running' LIMIT 1", [ctx.bot.id])).rows[0];
const busyText = job => [header('📣', 'BROADCAST'), '', `⏳ A broadcast is already being sent (${Number(job.sent)} of ${Number(job.total)}).`, 'Wait for it to finish, then send the next one.'].join('\n');
// One broadcast waits for Confirm at a time: typed text (adm_broadcast) or a message to copy (adm_broadcast_copy), never both.
const PENDING = "settings-'adm_broadcast'-'adm_broadcast_copy'";
const savePending = (ctx, pending) => ctx.pool.query(`UPDATE hosted_bots SET settings=(${PENDING})||$2::jsonb WHERE id=$1`, [ctx.bot.id, JSON.stringify(pending)]);
const MEDIA_KINDS = [['photo', 'photo'], ['video', 'video'], ['animation', 'GIF'], ['document', 'file'], ['audio', 'audio'], ['voice', 'voice message'], ['video_note', 'video message'], ['sticker', 'sticker']];
const CONFIRM_KEYS = [[green('Send To All', 'abs')], [red('Cancel', 'abx')]];

async function broadcastPrompt(ctx) {
  const job = await sendingNow(ctx);
  if (job) { await setWait(ctx, ''); return show(ctx, busyText(job), [[red('Back', 'adm')]]); }
  return send(ctx, [`✍️ Type the message to send to all <b>${await audience(ctx)}</b> customers of this bot,`, 'or send or forward here one photo, video or file (with its caption).'].join('\n'), [[red('Cancel', 'adm')]]);
}
async function broadcastTyped(ctx, text) {
  const body = text.slice(0, 3500);
  await savePending(ctx, { adm_broadcast: body });
  const preview = body.length > 1200 ? `${body.slice(0, 1200)}…` : body;
  return send(ctx, [header('📣', 'CONFIRM BROADCAST'), `👥 Goes to <b>${await audience(ctx)}</b> customers.`, '', richHtml(preview)].join('\n'), CONFIRM_KEYS);
}
/** Whether a message the admin sent while the bot waits for a broadcast is something to copy to every customer (anything but typed text). */
// A typed text that carries premium emojis is copied too (owner's rule, 2026-12-30): typed text is kept as plain letters, which would lose them.
const hasPremium = msg => Array.isArray(msg?.entities) && msg.entities.some(e => e?.type === 'custom_emoji');
export const isBroadcastMedia = (waiting, msg) => waiting === 'adm_bc' && (!msg?.text || hasPremium(msg)) && Number.isInteger(msg?.message_id);
// A photo, video, file or forwarded message: customers get a copy of this very message, caption included, without a "forwarded from" line.
export async function broadcastMedia(ctx, msg) {
  await savePending(ctx, { adm_broadcast_copy: { chat: ctx.chatId, message: msg.message_id } });
  const kind = MEDIA_KINDS.find(([key]) => msg[key])?.[1] ?? 'message';
  return send(ctx, [header('📣', 'CONFIRM BROADCAST'), `👥 Goes to <b>${await audience(ctx)}</b> customers.`, '', `📎 The ${kind} you just sent goes out exactly as it is${msg.caption ? ', with its caption' : ''}.`,
    'Do not delete it from this chat until the broadcast has finished.'].join('\n'), CONFIRM_KEYS);
}
// Queued exactly like a broadcast from the website; the runtime sends it. The saved text is taken once, so a second press sends nothing.
async function broadcastSend(ctx) {
  const queued = await transaction(ctx.pool, async client => {
    const bot = (await client.query('SELECT settings FROM hosted_bots WHERE id=$1 FOR UPDATE', [ctx.bot.id])).rows[0];
    const body = String(bot?.settings?.adm_broadcast ?? '').trim();
    const copy = bot?.settings?.adm_broadcast_copy;
    const copied = Number.isSafeInteger(copy?.chat) && Number.isSafeInteger(copy?.message) ? copy : null;
    if (!body && !copied) return { problem: 'none' };
    const job = (await client.query("SELECT total,sent FROM bot_broadcasts WHERE bot_id=$1 AND state='running' LIMIT 1", [ctx.bot.id])).rows[0];
    if (job) return { problem: 'busy', job };
    const total = Number((await client.query('SELECT count(*) AS total FROM bot_users WHERE bot_id=$1 AND is_banned=false', [ctx.bot.id])).rows[0].total);
    await client.query('INSERT INTO bot_broadcasts(id,bot_id,body,state,total,copy_chat_id,copy_message_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [randomUUID(), ctx.bot.id, copied ? '' : body, total ? 'running' : 'done', total, copied?.chat ?? null, copied?.message ?? null]);
    await client.query(`UPDATE hosted_bots SET settings=${PENDING} WHERE id=$1`, [ctx.bot.id]);
    await logEvent(client, ctx.bot.id, `Broadcast queued for ${total} users by the bot admin in Telegram`);
    return { total };
  });
  if (queued.problem === 'busy') return show(ctx, busyText(queued.job), [[red('Back', 'adm')]]);
  if (queued.problem) return adminPanel(ctx);
  return show(ctx, [header('📣', 'BROADCAST STARTED'), '', `✅ Your message is being sent to <b>${queued.total}</b> customers.`, 'It goes out in small batches, so a big list takes a few minutes.'].join('\n'), [[red('Back', 'adm')]]);
}
async function broadcastCancel(ctx) {
  await ctx.pool.query(`UPDATE hosted_bots SET settings=${PENDING} WHERE id=$1`, [ctx.bot.id]);
  return adminPanel(ctx);
}

/* ───────────── message to one customer ───────────── */

const who = user => `<b>${escapeHtml(user.name || 'this user')}</b> (<code>${user.tg_user_id}</code>)`;
// Asks for the message itself; the bot now waits for it (amu:<id>).
async function messagePrompt(ctx, user) {
  await setWait(ctx, `amu:${user.tg_user_id}`);
  return send(ctx, [`✍️ Type the message for ${who(user)},`, 'or send or forward here a photo, video, file, sticker or any other message.'].join('\n'), [[red('Cancel', 'adm')]]);
}
async function messageUserTyped(ctx, text) {
  const user = await lookUp(ctx, text);
  if (user) return messagePrompt(ctx, user);
  await setWait(ctx, 'adm_mu');
  return send(ctx, '❌ No customer of this bot matches that. Send their Telegram ID (numbers) or @username:', [[red('Cancel', 'adm')]]);
}
/** Whether a message the admin sent is the one to pass on to a single customer: anything but a command, while the bot waits for it. */
export const isUserMessage = (waiting, msg) => /^amu:\d{1,15}$/.test(String(waiting)) && Number.isInteger(msg?.message_id) && !String(msg?.text ?? '').trim().startsWith('/');
// Typed text, a photo, video, file or forwarded message: the customer gets a copy of this very message, without a "forwarded from" line.
export async function userMessage(ctx, waiting, msg) {
  const uid = String(waiting).slice(4);
  const user = await findUser(ctx, uid);
  if (!user) return adminPanel(ctx, true);
  const kind = MEDIA_KINDS.find(([key]) => msg[key])?.[1] ?? 'message';
  return send(ctx, [header('✉️', 'CONFIRM MESSAGE'), `👤 Goes only to ${who(user)}.`, '', `📎 The ${kind} you just sent goes out exactly as it is${msg.caption ? ', with its caption' : ''}.`].join('\n'),
    [[green('Send', `ams:${uid}:${msg.message_id}`)], [red('Cancel', 'adm')]]);
}
async function messageSend(ctx, arg) {
  const [uid, mid] = arg.split(':');
  if (!/^\d{1,12}$/.test(mid ?? '')) return adminPanel(ctx);
  const user = await findUser(ctx, uid);
  if (!user) return adminPanel(ctx);
  const back = [[blue('Send Another', `amu:${uid}`)], [blue('User Details', `adu:${uid}`)], [red('Back', 'adm')]];
  try { await ctx.tg('copyMessage', { chat_id: Number(uid), from_chat_id: ctx.chatId, message_id: Number(mid) }); }
  catch (error) {
    const why = error instanceof TelegramError && error.status === 403 ? 'This user has blocked the bot or never started it.' : 'Telegram refused it. The message may have been deleted from this chat; send it again.';
    return show(ctx, [header('❌', 'MESSAGE NOT SENT'), '', `👤 ${who(user)}`, why].join('\n'), back);
  }
  await logEvent(ctx.pool, ctx.bot.id, `Message sent to user ${uid} by the bot admin in Telegram`);
  return show(ctx, [header('✅', 'MESSAGE SENT'), '', `👤 Delivered to ${who(user)}.`].join('\n'), back);
}

/* ───────────── routing ───────────── */

// A button only the admin has. The caller has already checked who pressed it.
export async function adminAction(ctx, action, arg) {
  switch (action) {
    case 'admu': return send(ctx, '✍️ Send the customer\'s Telegram ID (numbers) or @username:', [[red('Cancel', 'adm')]]);
    case 'adu': { const user = await findUser(ctx, arg); return user ? userCard(ctx, user) : adminPanel(ctx); }
    case 'auh': { const user = await findUser(ctx, arg); return user ? userHistory(ctx, user) : adminPanel(ctx); }
    case 'aba': case 'abc': return amountPrompt(ctx, action, arg);
    case 'abk': return amountConfirmed(ctx, arg);
    case 'admb': return broadcastPrompt(ctx);
    case 'abs': return broadcastSend(ctx);
    case 'abx': return broadcastCancel(ctx);
    case 'admm': return send(ctx, '✍️ Send the Telegram ID (numbers) or @username of the customer to message:', [[red('Cancel', 'adm')]]);
    case 'amu': { const user = await findUser(ctx, arg); return user ? messagePrompt(ctx, user) : adminPanel(ctx); }
    case 'ams': return messageSend(ctx, arg);
    case 'aem': return emojiList(ctx, arg);
    case 'admt': return ticketsScreen(ctx);
    case 'tkv': return ticketView(ctx, arg);
    case 'tkr': return replyPrompt(ctx, arg);
    case 'tkc': return closeTicket(ctx, arg);
    default: return adminPanel(ctx);
  }
}

// Something the admin typed. Returns false when it is not admin business, so the usual handling continues.
export async function adminText(ctx, waiting, text, msg) {
  if (!text) return false;
  if (text.startsWith('/')) {
    if (!/^\/admin(@\w+)?$/.test(text)) return false;
    await adminPanel(ctx, true); return true;
  }
  // Answering a ticket by replying to the message the bot sent about it.
  const quoted = String(msg.reply_to_message?.text ?? msg.reply_to_message?.caption ?? '');
  const replied = TICKET_ID.exec(quoted)?.[0];
  if (replied) { await adminReply(ctx, replied, text); return true; }
  if (waiting === 'adm_user') { await userTyped(ctx, text); return true; }
  if (waiting === 'adm_bc') { await broadcastTyped(ctx, text); return true; }
  if (waiting === 'adm_mu') { await messageUserTyped(ctx, text); return true; }
  const [kind, value] = String(waiting).split(/:(.*)/s);
  if ((kind === 'aba' || kind === 'abc') && isUserId(value)) { await amountTyped(ctx, kind, value, text); return true; }
  if (kind === 'tkr' && isTicketId(value)) { await adminReply(ctx, value, text); return true; }
  return false;
}

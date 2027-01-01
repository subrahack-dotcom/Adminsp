// The hosted Telegram shop bot: one code for every bot, personalised by its own row in hosted_bots.
// Screens, texts and button layout follow the owner's demo bot (docs/handoff/demo-bot/bot.ts).
import { logEvent } from '../routes/bot-shop.js';
import { botCatalog, customerPricePaise, findPlan as planOf, productLabel, productRows } from './catalog.js';
import { upstreamCall, upstreamConfig } from '../upstream.js';
import { directConfig } from './direct.js';
import { bestCoupon, buyAfterPayment, couponPricePaise, fulfilPurchase, newBuyNonce, reconcilePurchase, reservePurchase } from './purchases.js';
import { orderRef, queueAlert } from './alerts.js';
import { MIN_DEPOSIT_PAISE, checkDeposit, depositGateway, openDeposit, parseAmountPaise, paymentBlock } from './deposits.js';
import { qrPng } from './qr.js';
import { sendRoleBanner } from './role-banner.js';
import { istDate, parseOdds, pickPrize, referralPct, resellerFeePaise, buyReseller, spinOnce, spinOpen } from './rewards.js';
import { DIVIDER, escapeHtml, header, istDay, istMonth, istStamp, maskName, rupees } from './format.js';
import { ADMIN_ACTIONS, adminAction, adminText, adminWait, broadcastMedia, isBroadcastMedia, isUserMessage, userMessage } from './admin.js';
import { latestOpenTicket, openTicket, ticketMessage } from './tickets.js';
import { BACK_MENU, blue, green, isAdmin, message, red, send, show } from './ui.js';
import { isOwner } from './owners.js';
import { screenKeyboard, screenLook, screenText, shopName } from './design.js';
import { buttonLook } from './notify.js';
import { emojiBook, emojisInMessage, keepEmojis, repeatsInMessage, usesEmojis } from './emojis.js';


// A saved emoji is either a Telegram custom emoji ID (digits) or "unicode:<emoji>".
const emojiText = stored => (String(stored ?? '').startsWith('unicode:') ? `${String(stored).slice(8)} ` : '');
const emojiIcon = stored => (/^\d+$/.test(String(stored ?? '')) ? { icon_custom_emoji_id: String(stored) } : {});

export { botCatalog, customerPricePaise };

/* ───────────── screens ───────────── */

/**
 * Shows one screen in the bot owner's own design (server/src/bot/design.js): `values` fill the {words} of its text, `special` gives a
 * button another target, `before` / `after` are rows the bot adds itself, `more` is text the bot adds under the owner's text.
 * `raw` fills a {word} with text the bot made itself, formatting included (a product's list of plans); `repeat` gives a repeated button its copies.
 * A design Telegram refuses can never stop the bot: the standard screen is shown instead and the owner is told in the bot's log.
 */
async function paint(ctx, id, values = {}, { fresh = false, special = {}, before = [], after = [], more = '', via = null, raw = {}, repeat = {}, missing = [] } = {}) {
  const out = via ?? (fresh ? send : show);
  // An empty raw value takes its own line with it, so no blank line is left behind.
  const fill = text => Object.entries(raw).reduce((t, [key, html]) => t.replace(new RegExp(`\\{${key}\\}${html ? '' : '\\n?'}`, 'g'), () => html), text);
  const build = (plain, book = null, look = without(plain, missing)) => [fill(screenText(look, values, book)) + more, [...before, ...screenKeyboard(look, special, book, values, repeat), ...after]];
  const look = screenLook(ctx.bot, id);
  if (!look.custom) return out(ctx, ...build(look));
  try { return await out(ctx, ...build(look, usesEmojis(look) ? await emojiBook(ctx.pool, ctx.bot.id) : null)); }
  catch (error) {
    await logEvent(ctx.pool, ctx.bot.id, `Your design for the "${id}" screen could not be shown, so the standard one was used: ${error.message}`.slice(0, 480)).catch(() => {});
    return out(ctx, ...build(screenLook(ctx.bot, id, true)));
  }
}

const mainMenu = (ctx, fresh = false) => paint(ctx, 'menu', { shop: ctx.shopName, SHOP: ctx.shopName.toUpperCase(), name: ctx.user.name || 'there' },
  { fresh, after: isAdmin(ctx) ? [[blue('Admin Panel', 'adm')]] : [] });   // only the bot's own admin sees the Admin Panel button

// A part of the demo bot that is not switched on yet. It never pretends to work.

// The product list: the owner's own top text and Back button around the buttons the bot makes from the catalogue.
const shopList = (ctx, more, rows, back) => paint(ctx, 'shop', { shop: ctx.shopName, SHOP: ctx.shopName.toUpperCase() }, { more: `\n${more}`, before: rows, special: { back: { callback_data: back } } });

async function categoryGroups(ctx, products) {
  const cats = (await ctx.pool.query('SELECT id,name,emoji_id FROM bot_categories WHERE bot_id=$1 ORDER BY created_at,id', [ctx.bot.id])).rows;
  const links = (await ctx.pool.query('SELECT cp.category_id,cp.product_id FROM bot_category_products cp JOIN bot_categories c ON c.id=cp.category_id WHERE c.bot_id=$1', [ctx.bot.id])).rows;
  const placed = new Set(links.map(l => l.product_id));
  const groups = cats.map(c => ({ ...c, products: products.filter(p => links.some(l => l.category_id === c.id && l.product_id === p.id)) })).filter(g => g.products.length);
  const rest = products.filter(p => !placed.has(p.id));
  if (rest.length) groups.push({ id: 'other', name: ctx.bot.other_name, emoji_id: ctx.bot.other_emoji, products: rest });
  return groups;
}

async function shopScreen(ctx, categoryId = '') {
  const products = await botCatalog(ctx.pool, ctx.bot, ctx.user);
  let list = products; let title = ''; let back = 'menu';
  if (ctx.bot.category_mode) {
    const groups = await categoryGroups(ctx, products);
    const group = groups.find(g => g.id === categoryId);
    if (!group) {
      const keyboard = groups.map(g => [blue(`${emojiText(g.emoji_id)}${g.name.toUpperCase()}`, `cat:${g.id}`, emojiIcon(g.emoji_id))]);
      return shopList(ctx, `\n📁 <b>Choose a category</b>${groups.length ? '' : '\n\n<i>No products here yet.</i>'}`, keyboard, 'menu');
    }
    list = group.products; title = `\n📁 <b>${escapeHtml(group.name.toUpperCase())}</b>`; back = 'shop';
  }
  // Each product keeps its place in the list and its own width (half or full line). A product under maintenance is red;
  // pressing it only shows a popup and never opens the product. Every other product has the colour its bot owner chose (blue by itself).
  const button = p => p.maintenance
    ? red(productLabel(p), `pm:${p.id}`)
    : { ...buttonLook(productLabel(p), p.color === 'none' ? '' : p.color), callback_data: `prod:${p.id}`, ...emojiIcon(p.emoji) };
  const keyboard = productRows(list).map(row => row.map(p => button(p)));
  return shopList(ctx, `${title}${list.length ? '' : '\n\n<i>No products here yet.</i>'}`, keyboard, back);
}

// A price under an event discount. On a button (plain text only): the old price struck through with combining strokes, the new price
// and the badge, "₹1̶0̶0̶ ₹90 🔥 10% OFF"; the bot's button font then redraws its letters and digits like any other button name.
// In a message: the same with real strikethrough. Without a discount both are the plain price, as before.
const strike = text => [...String(text)].map(ch => `${ch}\u0336`).join('');
export const salePriceLabel = plan => (plan.was ? `${strike(plainRupees(plan.was))} ${plainRupees(plan.paise)} 🔥 ${plan.badge}` : rupees(plan.paise));
export const salePriceHtml = plan => (plan.was ? `<s>${rupees(plan.was)}</s> <b>${rupees(plan.paise)}</b> 🔥 <b>${escapeHtml(plan.event ? `${plan.event}: ` : '')}${escapeHtml(plan.badge)}</b>` : rupees(plan.paise));

async function productScreen(ctx, productId) {
  const product = (await botCatalog(ctx.pool, ctx.bot, ctx.user)).find(p => p.id === productId);
  if (!product) return shopScreen(ctx);
  if (product.maintenance) return shopScreen(ctx);
  // Owner's rule: stock is never shown here. Every plan can be picked; a plan with nothing left answers "Out of Stock" after the customer paid.
  // The bot owner's own design (the Product screen): {plans} in the text is this list, and the plan button is repeated once for each plan.
  // A plan under an event discount shows its old price struck through, the new price and the badge, on the button and in the list.
  const plans = product.plans.map(plan => ({ values: { plan: plan.label, price: salePriceLabel(plan) }, target: { callback_data: `plan:${plan.id}` } }));
  const event = product.plans.find(plan => plan.was && plan.event)?.event;
  const list = `${event ? `🎉 <b>${escapeHtml(event.toUpperCase())}</b>\n\n` : ''}${product.plans.map(plan => `✅ <b>${escapeHtml(plan.label)}</b>\n— 💰 Price: ${salePriceHtml(plan)}\n`).join('\n')}`;
  return paint(ctx, 'product', { product: product.name, PRODUCT: product.name.toUpperCase() }, { raw: { plans: list }, repeat: { plan: plans } });
}

const orderStats = async ctx => (await ctx.pool.query(`SELECT (SELECT count(*) FROM bot_orders WHERE bot_id=$1 AND tg_user_id=$2) AS orders,
  (SELECT COALESCE(sum(price_paise),0) FROM bot_orders WHERE bot_id=$1 AND tg_user_id=$2) AS spent,
  (SELECT count(*) FROM bot_deposits WHERE bot_id=$1 AND tg_user_id=$2 AND status='paid') AS deposits,
  (SELECT COALESCE(sum(amount_paise),0) FROM bot_deposits WHERE bot_id=$1 AND tg_user_id=$2 AND status='paid') AS deposited`, [ctx.bot.id, ctx.user.tg_user_id])).rows[0];
// What an order is called: the bot's own running number (#1, #2 ...) and the long Order ID. An order brought from an old bot keeps
// that bot's ID as its long one; an order without a number (a reseller upgrade) is named by its long ID in both places.
export function orderWords(order) {
  const ref = order.old_ref || (order.id ? orderRef(order.id) : '');
  return { order_no: order.order_no ? `#${order.order_no}` : ref, order_ref: ref };
}
// A design line that names something this order does not have is left out, not shown with an empty place.
const without = (look, missing) => ({ ...look, text: missing.reduce((text, word) => text.replace(new RegExp(`^.*\\{${word}\\}.*\\n?`, 'gm'), ''), look.text) });

const recentOrders = async ctx => (await ctx.pool.query(`SELECT o.id,o.item,o.price_paise,o.created_at,o.order_no,(SELECT p.old_ref FROM bot_purchases p WHERE p.id=o.id) AS old_ref FROM bot_orders o
  WHERE o.bot_id=$1 AND o.tg_user_id=$2 ORDER BY o.created_at DESC,o.id LIMIT 10`, [ctx.bot.id, ctx.user.tg_user_id])).rows;

// Commission goes straight to the wallet; only a customer with referral money from before that still sees its line.
const oldRef = user => (Number(user.ref_balance_paise) > 0 ? [] : ['ref_balance']);

async function profileScreen(ctx) {
  const s = await orderStats(ctx); const u = ctx.user;
  return paint(ctx, 'profile', { id: u.tg_user_id, name: u.name, balance: rupees(u.wallet_paise), orders: Number(s.orders), spent: rupees(s.spent), deposited: rupees(s.deposited),
    ref_balance: rupees(u.ref_balance_paise), joined: istDay(u.created_at), account: u.is_reseller ? '💎 Reseller account' : '👤 Standard account' }, { missing: oldRef(u) });
}

// Telegram takes at most 4096 characters; the list stops before the message could grow past this.
const KEYS_ROOM = 3200;
/** The My Keys list: every bought key written as the bot's "My Keys — one order" design (design.js), newest first. */
export function keyLines(keys, look, book = null) {
  const lines = []; let used = 0;
  for (const k of keys) {
    const cut = k.item.lastIndexOf(' — ');
    const product = cut < 0 ? k.item : k.item.slice(0, cut); const plan = cut < 0 ? '' : k.item.slice(cut + 3);
    const words = orderWords(k);
    // A Glory launch has no key to show, so it keeps its own fixed lines.
    const line = k.guild_id ? `🎮 ${escapeHtml(k.item)}${words.order_no ? ` · ${escapeHtml(words.order_no)}` : ''}\n   🛡 Guild <code>${escapeHtml(k.guild_id)}</code> — launch done\n   💰 ${rupees(k.price_paise)} │ 📅 ${istStamp(k.created_at)}\n━━━━━━━━━━━━━━━━━━━━━━`
      // An item without a plan takes the line that names the plan away with it.
      : screenText(without(look, [...(plan ? [] : ['plan']), ...(words.order_no ? [] : ['order_no', 'order_ref'])]),
        { ...words, product, PRODUCT: product.toUpperCase(), plan, key: k.key_text, paid: rupees(k.price_paise), date: istStamp(k.created_at) }, book);
    if (lines.length && used + line.length > KEYS_ROOM) break;
    lines.push(line); used += line.length + 1;
  }
  return lines;
}
async function keysScreen(ctx) {
  const keys = (await ctx.pool.query(`SELECT p.id,p.item,p.key_text,p.guild_id,p.price_paise,p.created_at,p.old_ref,(SELECT o.order_no FROM bot_orders o WHERE o.id=p.id) AS order_no
    FROM bot_purchases p WHERE p.bot_id=$1 AND p.tg_user_id=$2 AND p.status='completed' ORDER BY p.created_at DESC,p.id LIMIT 10`, [ctx.bot.id, ctx.user.tg_user_id])).rows;
  const list = lines => `\n\n${keys.length ? lines.join('\n') : 'No keys yet. Buy your first product from the shop.'}`;
  const look = screenLook(ctx.bot, 'keyline');
  if (!look.custom) return paint(ctx, 'keys', {}, { more: list(keyLines(keys, look)) });
  // An order design Telegram refuses can never hide the customer's keys: the standard lines are shown instead and the owner is told in the bot's log.
  try { return await paint(ctx, 'keys', {}, { more: list(keyLines(keys, look, usesEmojis(look) ? await emojiBook(ctx.pool, ctx.bot.id) : null)) }); }
  catch (error) {
    await logEvent(ctx.pool, ctx.bot.id, `Your design for "My Keys — one order" could not be shown, so the standard one was used: ${error.message}`.slice(0, 480)).catch(() => {});
    return paint(ctx, 'keys', {}, { more: list(keyLines(keys, screenLook(ctx.bot, 'keyline', true))) });
  }
}

/* Guild Glory status: the real shop moves a launch through pending, running, done or failed. */
const LAUNCH_STATES = { pending: '⏳ In queue', queued: '⏳ In queue', running: '🚀 Running', done: '✅ Done', failed: '❌ Failed' };
const launchLabel = state => LAUNCH_STATES[state] ?? '⏳ Processing';
// The customer's last Glory launches, each asked again from the real shop before it is shown.
async function launchesScreen(ctx) {
  const mine = "bot_id=$1 AND tg_user_id=$2 AND guild_id<>''";
  const open = (await ctx.pool.query(`SELECT * FROM bot_purchases WHERE ${mine} AND status='pending' ORDER BY created_at DESC,id LIMIT 5`, [ctx.bot.id, ctx.user.tg_user_id])).rows;
  for (const p of open) await reconcilePurchase(ctx.pool, ctx.fetcher, ctx.bot, p).catch(error => console.error(`bot_launch_check_failed ${p.id} ${error.message}`));
  const rows = (await ctx.pool.query(`SELECT p.item,p.guild_id,p.status,p.created_at,p.launch,o.upstream_state,o.delivery FROM bot_purchases p LEFT JOIN purchase_orders o ON o.id=p.seller_order_id
    WHERE ${mine.replace(/(bot_id|tg_user_id|guild_id)/g, 'p.$1')} ORDER BY p.created_at DESC,p.id LIMIT 5`, [ctx.bot.id, ctx.user.tg_user_id])).rows;
  const lines = [header('🛡', 'GLORY STATUS'), ''];
  if (!rows.length) lines.push('No Glory launches yet.', '');
  for (const r of rows) {
    // A launch ordered straight from the real shop keeps its own state on the purchase.
    const own = r.launch ?? r.delivery?.launch; const upstreamState = r.launch?.state ?? r.upstream_state;
    const detail = typeof own?.detail === 'string' ? own.detail : '';
    const state = r.status === 'completed' ? LAUNCH_STATES.done : r.status === 'refunded' ? '↩️ Failed — money returned to your wallet'
      : upstreamState === 'failed' ? '❌ Failed — the shop is checking your payment' : launchLabel(upstreamState);
    lines.push(`— 📦 ${escapeHtml(r.item.toUpperCase())} · ${istDay(r.created_at)}`, `🛡 Guild <code>${escapeHtml(r.guild_id)}</code>`, `📊 Status: <b>${state}</b>`, ...(detail ? [`ⓘ ${escapeHtml(detail)}`] : []), '');
  }
  lines.push(`🕒 Checked: ${new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata' })} IST`);
  return show(ctx, lines.join('\n'), [[blue('Check Status', 'gst')], BACK_MENU]);
}
/** What the customer is told when a waiting launch moves to a new step (null when the step needs no message). */
export function launchStepMessage(purchase, step) {
  if (step !== 'running' && step !== 'failed') return null;
  const body = step === 'running' ? 'Your launch has started. You will get a message here when it is done.'
    : 'Your launch failed in the shop. The shop is checking your payment; you will get a message here.';
  return { text: [step === 'running' ? header('🚀', 'GLORY LAUNCH RUNNING') : header('❌', 'GLORY LAUNCH FAILED'), '', `📦 ${escapeHtml(purchase.item.toUpperCase())}`, `🛡 Guild ID: <code>${escapeHtml(purchase.guild_id)}</code>`, '', body].join('\n'),
    keyboard: [[blue('Check Status', 'gst')], BACK_MENU] };
}

/** One order of the All Orders list, written as the bot's "All Orders — one order" design (design.js). */
export function orderLine(order, look, book = null) {
  const words = orderWords(order);
  return screenText(without(look, words.order_no ? [] : ['order_no', 'order_ref']),
    { ...words, item: String(order.item).toUpperCase(), day: istDay(order.created_at), paid: rupees(order.price_paise) }, book);
}

async function historyScreen(ctx) {
  const s = await orderStats(ctx); const orders = await recentOrders(ctx);
  const deposits = (await ctx.pool.query('SELECT amount_paise,status,created_at FROM bot_deposits WHERE bot_id=$1 AND tg_user_id=$2 ORDER BY created_at DESC,id LIMIT 10', [ctx.bot.id, ctx.user.tg_user_id])).rows;
  // Wallet lines brought from the owner's old bot that are neither an order nor a deposit above: credits by the admin and refunds.
  const wallet = (await ctx.pool.query('SELECT delta_paise,note,created_at FROM bot_wallet_lines WHERE bot_id=$1 AND tg_user_id=$2 AND in_history ORDER BY created_at DESC,id LIMIT 10', [ctx.bot.id, ctx.user.tg_user_id])).rows;
  const others = [...deposits.map(d => ({ at: d.created_at, line: `— 📥 ${istDay(d.created_at)} · Deposit ${rupees(d.amount_paise)} · ${d.status === 'paid' ? 'approved' : d.status}` })),
    ...wallet.map(w => ({ at: w.created_at, line: `— 💼 ${istDay(w.created_at)} · ${escapeHtml(w.note.slice(0, 60) || 'Wallet change')} · ${Number(w.delta_paise) < 0 ? '−' : '+'}${rupees(Math.abs(Number(w.delta_paise)))}` }))];
  const values = { spent: rupees(s.spent), orders: Number(s.orders), deposited: rupees(s.deposited), deposits: Number(s.deposits) };
  const show = (look, book) => {
    const rows = [...orders.map(o => ({ at: o.created_at, line: orderLine(o, look, book) })), ...others].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 10);
    return paint(ctx, 'orders', values, { more: `\n\n${rows.length ? rows.map(r => r.line).join('\n') : 'No orders or deposits yet.'}` });
  };
  const look = screenLook(ctx.bot, 'orderline');
  if (!look.custom) return show(look, null);
  // An order design Telegram refuses can never hide the customer's history: the standard lines are shown instead.
  try { return await show(look, usesEmojis(look) ? await emojiBook(ctx.pool, ctx.bot.id) : null); }
  catch (error) {
    await logEvent(ctx.pool, ctx.bot.id, `Your design for "All Orders — one order" could not be shown, so the standard one was used: ${error.message}`.slice(0, 480)).catch(() => {});
    return show(screenLook(ctx.bot, 'orderline', true), null);
  }
}

async function topBuyersScreen(ctx) {
  const month = istMonth();
  const rows = (await ctx.pool.query(`SELECT o.tg_user_id,COALESCE(max(u.name),'') AS name,sum(o.price_paise) AS spent FROM bot_orders o
    LEFT JOIN bot_users u ON u.bot_id=o.bot_id AND u.tg_user_id=o.tg_user_id WHERE o.bot_id=$1 AND o.created_at>=$2 GROUP BY o.tg_user_id ORDER BY sum(o.price_paise) DESC,o.tg_user_id LIMIT 500`, [ctx.bot.id, month.start])).rows;
  const medals = ['🥇', '🥈', '🥉'];
  const top = rows.slice(0, 10).map((r, i) => `${medals[i] ?? `${i + 1}.`} ${escapeHtml(maskName(r.name || 'User'))} — ${rupees(r.spent)}`);
  const mine = rows.findIndex(r => String(r.tg_user_id) === String(ctx.user.tg_user_id));
  const prize = Math.round(Number(ctx.settings.top_buyer_prize || 0) * 100);   // set by the bot's owner; no line when there is no prize
  const more = [...(prize > 0 ? [`🎁 #1 Buyer wins ${rupees(prize)} after month end`] : []), '🔄 Rankings reset on the 1st', '',
    top.length ? top.join('\n') : 'No completed purchases this month yet.', DIVIDER, '👤 <b>Your Ranking</b>',
    `${escapeHtml(ctx.user.name)} | 💎 ${ctx.user.is_reseller ? 'Reseller' : 'User'}`,
    mine >= 0 ? `#${mine + 1} — ${rupees(rows[mine].spent)}` : 'Unranked — make your first purchase!'].join('\n');
  return paint(ctx, 'top', { month: month.label }, { more: `\n${more}` });
}

/* ───────────── referral, lucky spin, video guide, unlock reseller ───────────── */

async function referralScreen(ctx) {
  const s = (await ctx.pool.query(`SELECT (SELECT count(*) FROM bot_users WHERE bot_id=$1 AND referred_by=$2) AS referrals,
    (SELECT COALESCE(sum(amount_paise),0) FROM bot_referral_earnings WHERE bot_id=$1 AND referrer_id=$2) AS earned`, [ctx.bot.id, ctx.user.tg_user_id])).rows[0];
  const link = `https://t.me/${ctx.bot.bot_username}?start=ref_${ctx.user.tg_user_id}`;
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(`Get digital keys instantly at ${ctx.shopName}`)}`;
  return paint(ctx, 'ref', { percent: referralPct(ctx.settings), referrals: Number(s.referrals), earned: rupees(s.earned), ref_balance: rupees(ctx.user.ref_balance_paise), link }, { special: { share: { url: share } }, missing: oldRef(ctx.user) });
}

const SPIN_CLOSED = [header('🎰', 'LUCKY SPIN'), '', '🔒 Lucky Spin is closed in this shop right now.', 'Please check back later.'].join('\n');
async function spinScreen(ctx) {
  if (!spinOpen(ctx.settings)) return show(ctx, SPIN_CLOSED, [BACK_MENU]);
  return paint(ctx, 'spin', { balance: rupees(ctx.user.wallet_paise) });
}
async function doSpin(ctx) {
  if (!spinOpen(ctx.settings)) return show(ctx, SPIN_CLOSED, [BACK_MENU]);
  const result = body => show(ctx, [header('🎰', 'LUCKY SPIN'), '', body, '', '🌅 Come back tomorrow for another free spin!'].join('\n'), [BACK_MENU]);
  const taken = '⏳ <b>You already used today\'s free spin.</b>';
  const day = istDate();
  if ((await ctx.pool.query('SELECT 1 FROM bot_spins WHERE bot_id=$1 AND tg_user_id=$2 AND spin_day=$3', [ctx.bot.id, ctx.user.tg_user_id, day])).rowCount) return result(taken);
  if (ctx.spinDelay) { await show(ctx, '🎰 Spinning....', []); await new Promise(resolve => setTimeout(resolve, ctx.spinDelay)); }
  const won = await spinOnce(ctx.pool, ctx.bot, ctx.user, pickPrize(parseOdds(ctx.settings), Math.random(), Math.random()), day);
  if (won.used) return result(taken);
  if (won.type === 'balance') return result(`🎉 <b>You won ${rupees(won.paise)}!</b>\n💼 It was added to your wallet.`);
  if (won.type === 'coupon') return result(`🎟️ <b>You won a ${won.percent}% coupon: <code>${won.code}</code></b>\nIt is applied automatically to your next purchase.`);
  return result('😢 <b>Better luck tomorrow!</b>');
}

// The guide is a video the bot's own admin sends to the bot in Telegram; customers see it under How To Buy.
const setSettings = (ctx, values) => ctx.pool.query('UPDATE hosted_bots SET settings=settings||$2::jsonb WHERE id=$1', [ctx.bot.id, JSON.stringify(values)]);
async function howToScreen(ctx) {
  const admin = isAdmin(ctx); const video = ctx.settings.howto_video;
  if (video) {
    try {
      // The owner's words go above the video as its caption.
      await paint(ctx, 'howto', {}, { before: admin ? [[red('Remove Video', 'hv:del')]] : [],
        via: (c, caption, keyboard) => c.tg('sendVideo', { chat_id: c.chatId, video, caption, parse_mode: 'HTML', reply_markup: { inline_keyboard: keyboard } }) });
      return;
    } catch (error) { await logEvent(ctx.pool, ctx.bot.id, `How To Use video could not be sent: ${error.message}`.slice(0, 480)); }
  }
  const note = admin ? '\n\n👑 <b>Admin:</b> send a video to this chat to set it as the guide.' : '';
  return paint(ctx, 'howto', {}, { more: `\n\n⏳ Video guide is not configured yet.${note}` });
}
async function offerGuideVideo(ctx, video) {
  if (typeof video.file_id !== 'string' || video.file_id.length > 250) return mainMenu(ctx, true);
  await setSettings(ctx, { howto_pending: video.file_id });
  return send(ctx, [header('📖', 'HOW TO USE — VIDEO GUIDE'), '', 'Use this video as the guide your customers see under <b>How To Buy</b>?'].join('\n'), [[green('Set As Guide Video', 'hv:set')], [red('Cancel', 'hv:no')]]);
}
async function guideVideoAction(ctx, what) {
  if (!isAdmin(ctx)) return mainMenu(ctx);
  const done = line => show(ctx, [header('📖', 'HOW TO USE — VIDEO GUIDE'), '', line].join('\n'), [BACK_MENU]);
  if (what === 'set' && ctx.settings.howto_pending) {
    await setSettings(ctx, { howto_video: ctx.settings.howto_pending, howto_pending: '' });
    await logEvent(ctx.pool, ctx.bot.id, 'How To Use video set by the bot admin');
    return done('✅ Saved. Customers now see this video under <b>How To Buy</b>.');
  }
  if (what === 'del') {
    await setSettings(ctx, { howto_video: '', howto_pending: '' });
    await logEvent(ctx.pool, ctx.bot.id, 'How To Use video removed by the bot admin');
    return send(ctx, [header('📖', 'HOW TO USE — VIDEO GUIDE'), '', '🗑️ Video removed. Send a new video here any time to set another one.'].join('\n'), [BACK_MENU]);
  }
  await setSettings(ctx, { howto_pending: '' });
  return done('Cancelled. Nothing was changed.');
}

const RESELLER_TITLE = header('💰', 'BECOME A RESELLER TODAY!');
const RESELLER_CLOSED = [RESELLER_TITLE, '', '🔒 The reseller program is not open in this shop right now.', 'Please check back later.'].join('\n');
async function resellerScreen(ctx) {
  const fee = resellerFeePaise(ctx.settings); const is = ctx.user.is_reseller;
  if (!is && fee <= 0) return show(ctx, RESELLER_CLOSED, [BACK_MENU]);
  // The owner's own design shows the price, so it is used whenever there is one; a reseller sees only Back.
  if (fee > 0) return paint(ctx, 'reseller', { price: rupees(fee), bot: ctx.bot.bot_username, balance: rupees(ctx.user.wallet_paise) },
    { more: `\n\n${is ? '✅ You are a reseller. Reseller prices are active.' : 'The price is taken from your wallet one time only.'}`, special: is ? { unlock: null, addbal: null } : {} });
  // A reseller in a shop that has no price set: the same page without the price lines.
  const text = [RESELLER_TITLE, '', '🚀 <b>Instant Reseller Upgrade!</b>', '├ ⚡ Instant reseller activation', '├ 💎 Unlock exclusive seller pricing', '├ 🌐 Best For Your Website And Bots',
    '├ 💰 Bulk Keys Available', '└ 🚀 Low Prices All', '', DIVIDER, '🚀 <b>No Manual Approval Required!</b>', '💰 Pay → ⚡ Instant Upgrade → 🚀 Start Selling', '',
    `🚀 <b>Bot username:</b> @${escapeHtml(ctx.bot.bot_username)}`, '', `👛 Wallet: ${rupees(ctx.user.wallet_paise)}`, '', '✅ You are a reseller. Reseller prices are active.'].join('\n');
  return show(ctx, text, [BACK_MENU]);
}
// Money leaves the wallet here, so the customer confirms first.
async function resellerConfirm(ctx) {
  const fee = resellerFeePaise(ctx.settings);
  if (ctx.user.is_reseller || fee <= 0) return resellerScreen(ctx);
  const text = [header('💰', 'CONFIRM RESELLER UPGRADE'), '', `— 💵 Price: <b>${rupees(fee)}</b>`, `— 👛 Wallet: ${rupees(ctx.user.wallet_paise)}`, '', 'Pay from your wallet and unlock reseller prices?'].join('\n');
  return show(ctx, text, [[green('Confirm', 'rslb')], [red('Back', 'reseller')]]);
}
async function resellerBuy(ctx) {
  const done = await buyReseller(ctx.pool, ctx.bot.id, ctx.user.tg_user_id);
  if (done.problem === 'short') {
    const text = [header('❌', 'INSUFFICIENT BALANCE'), '', `— 💵 Need: ${rupees(done.fee)}`, `— 💰 Have: ${rupees(done.wallet)}`, '', 'Add balance to your wallet and try again.'].join('\n');
    return show(ctx, text, [[green('Add Balance', 'addbal')], [red('Back', 'reseller')]]);
  }
  if (done.problem === 'closed') return show(ctx, RESELLER_CLOSED, [BACK_MENU]);
  if (done.problem) { ctx.user.is_reseller = true; return resellerScreen(ctx); }
  // The role banner (only when the bot owner switched it on) comes as a picture of its own, above the receipt.
  await sendRoleBanner(ctx.tg, ctx.bot, ctx.user.tg_user_id, done.event);
  const text = [header('✅', 'RESELLER UNLOCKED'), '', `— 💵 Paid: <b>${rupees(done.fee)}</b>`, `— 💼 New balance: <b>${rupees(done.wallet)}</b>`, '', '💎 <b>You are now a reseller!</b> Reseller prices are active.'].join('\n');
  return show(ctx, text, [[green('Shop Now', 'shop')], BACK_MENU]);
}

/* ───────────── add balance ───────────── */

const CANCEL = [red('Cancel', 'addbal')];
const PAY_PROBLEMS = {
  maintenance: '🛠️ Payments are paused for a short while. Please try again soon.',
  no_key: '⚠️ Payments are not set up in this shop yet. Please contact support.',
  unsupported: '⚠️ Payments are not set up in this shop yet. Please contact support.',
  bad_key: '⚠️ Payments are not set up in this shop yet. Please contact support.',
  busy: '⏳ Too many payments for this amount are waiting right now. Try a slightly different amount, or wait a few minutes.',
  too_many: '⏳ You already have payments waiting. Finish one, or wait a few minutes for them to expire.',
  amount: '⚠️ This amount cannot be paid by UPI here. Please add balance and pay with your wallet.',
};
export const depositPaidText = (amountPaise, walletPaise) => [header('✅', 'PAYMENT RECEIVED'), '', `— 💵 Amount: <b>${rupees(amountPaise)}</b>`, `— 💼 New balance: <b>${rupees(walletPaise)}</b>`, '', 'Your wallet is ready. Happy shopping!'].join('\n');

async function addBalanceScreen(ctx) {
  const block = paymentBlock(ctx.settings, depositGateway(ctx.bot));
  if (block) return show(ctx, [header('💳', 'ADD BALANCE'), '', PAY_PROBLEMS[block]].join('\n'), [BACK_MENU]);
  const amounts = [10, 20, 50, 100, 200, 500];
  const keyboard = [];
  for (let i = 0; i < amounts.length; i += 2) keyboard.push(amounts.slice(i, i + 2).map(a => green(`₹${a}`, `amt:${a}`)));
  return paint(ctx, 'addbal', {}, { before: keyboard });
}

// Told once, when a QR ran out unpaid.
export function depositExpiredMessage(deposit) {
  const text = [header('⌛', 'QR EXPIRED'), '', 'This payment QR has expired and nothing was charged.', 'Please do not pay on the old QR. Start again to get a new one.'].join('\n');
  return { text, keyboard: [[deposit.plan_id ? green('Shop Now', 'shop') : green('Add Balance', 'addbal')], BACK_MENU] };
}

// Told once, when a QR ran out and the gateway could not yet say whether it was paid (see checkDeposit).
export function depositCheckingMessage(deposit) {
  const text = [header('⏳', 'PAYMENT BEING CHECKED'), '', 'This QR has closed, and your payment could not be confirmed yet.',
    `<b>If you already paid, do not pay again.</b> Your ${deposit.plan_id ? 'order' : 'balance'} arrives here by itself as soon as the payment is confirmed.`, 'If you did not pay, ignore this message and start again.'].join('\n');
  return { text, keyboard: [BACK_MENU] };
}

// Told once, when a payment's eight minutes ended and the gateway never said whether it was paid (see checkDeposit): nothing is
// added by itself any more, so the customer is sent to the shop instead of being left waiting.
export function depositUnconfirmedMessage(deposit) {
  const text = [header('⚠️', 'PAYMENT NOT CONFIRMED'), '', 'Your payment could not be confirmed in time, so nothing was added automatically.',
    `<b>If you paid, do not pay again.</b> Contact support with your payment reference (UTR or transaction ID) and this ID: <code>${String(deposit.gateway_order_id ?? '').replace(/[<>&]/g, '')}</code>`, 'If you did not pay, ignore this message and start again.'].join('\n');
  return { text, keyboard: [BACK_MENU] };
}

// Shows one payment to the customer: the UPI QR to scan, or a Pay Now link when the gateway gave no UPI link.
// Owner's rule (2026-12-22): the button below shows only while the bot owner's "Pay by link button" switch in Payment is on.
// Owner's rule (2026-12-21): under the QR sits one "Pay by link" button: the gateway's own payment page when it has one, else this
// server's /pay/<payment id> page, which opens the customer's UPI app with the same payment as the QR.
// Owner's rule (2026-12-20): no "I Have Paid" and no Cancel under a QR. The payment is checked by itself every few
// seconds, the key or balance arrives by itself, and an unpaid QR is closed after five minutes.
// `item` names the plan being paid for; without it this is a plain Add Balance.
// Every payment (QR, link or a problem starting it) is a message of its own, never an edit of the menu bubble.
async function payScreen(ctx, amountPaise, fresh, item = null) {
  const back = item ? [red('Back', `plan:${item.planId}`)] : BACK_MENU;
  const title = item ? `PAYMENT FOR ${escapeHtml(item.title)}` : 'ADD BALANCE';
  const made = await openDeposit(ctx.pool, ctx.fetcher, ctx.bot, ctx.user, amountPaise, item ? item.title : '', ctx.payBase);
  if (made.problem) {
    // The shop owner sees why in Manage My Shop; the customer never sees gateway details.
    if (made.problem === 'bad_key') await logEvent(ctx.pool, ctx.bot.id, 'Add Balance failed: the payment gateway rejected your API key. Check it in Payment.');
    else if (made.detail) await logEvent(ctx.pool, ctx.bot.id, `Payment could not be started: ${made.detail}`.slice(0, 480));
    const text = [header('💳', title), '', PAY_PROBLEMS[made.problem] ?? '❌ The payment could not be started. Please try again.'].join('\n');
    return send(ctx, text, [back]);
  }
  if (item) await ctx.pool.query('UPDATE bot_deposits SET plan_id=$2,guild_id=$3 WHERE id=$1', [made.deposit.id, item.planId, item.guildId ?? '']);
  // The QR message is remembered so it can be taken away when it expires.
  const remember = sent => (sent?.message_id ? ctx.pool.query('UPDATE bot_deposits SET message_id=$2 WHERE id=$1', [made.deposit.id, sent.message_id]) : null);
  // The amount to pay can be a few paise above what was asked for (see openDeposit); all of it reaches the wallet.
  const asked = amountPaise; amountPaise = Number(made.deposit.amount_paise);
  // A plan under the smallest UPI payment is paid with that smallest payment; what is over the price stays in the wallet.
  const over = item?.pricePaise ? amountPaise - item.pricePaise : 0;
  const exact = over > 0 && item.pricePaise < MIN_DEPOSIT_PAISE
    ? [`⚠️ UPI payments start at ${rupees(MIN_DEPOSIT_PAISE)}, so pay exactly <b>${rupees(amountPaise)}</b>. The extra ${rupees(over)} stays in your wallet.`]
    : amountPaise === asked ? [] : [`⚠️ Pay exactly <b>${rupees(amountPaise)}</b>. The full amount is added to your wallet.`];
  if (made.upiLink) {
    const caption = [`💸 <b>${title}</b>`, `💰 Total Amount: <b>${rupees(amountPaise)}</b>`, `🆔 Ref ID: <code>${escapeHtml(made.deposit.gateway_order_id)}</code>`, ...exact, '',
      '📲 Scan this UPI QR with Paytm, PhonePe, or any UPI app.',
      item ? '⚡ Payment is verified automatically. Your order will be delivered here after payment confirmation.'
        : '⚡ Payment is verified automatically. The amount is added to your wallet as soon as it is received.',
      `⏰ This order will expire in ${made.minutes} minutes.`].join('\n');
    try {
      const link = ctx.settings.pay_link !== '1' ? '' : made.paymentUrl || (ctx.payBase && made.deposit.upi_link ? `${ctx.payBase}/pay/${made.deposit.id}` : '');
      await remember(await ctx.tg('sendPhoto', { chat_id: ctx.chatId, photo: await qrPng(made.upiLink), caption, parse_mode: 'HTML',
        ...(link ? { reply_markup: { inline_keyboard: [[{ text: 'Pay by link ↗', url: link, style: 'success' }]] } } : {}) }));
      return;
    } catch (error) {
      if (!made.paymentUrl) throw error;   // otherwise the link below still lets the customer pay
      await logEvent(ctx.pool, ctx.bot.id, `QR picture could not be sent, a payment link was shown instead: ${error.message}`.slice(0, 480));
    }
  } else await logEvent(ctx.pool, ctx.bot.id, `QR could not be made, a payment link was shown instead: ${made.note}`.slice(0, 480));
  const text = [header('💳', title), '', `— 💵 Amount: <b>${rupees(amountPaise)}</b>`, ...exact, '',
    '1️⃣ Tap <b>Pay Now</b> and pay the exact amount.', '2️⃣ Come back here after paying.', '',
    `⚡ Payment is verified automatically; nothing else needs to be pressed. This payment is valid for ${made.minutes} minutes.`].join('\n');
  await remember(await send(ctx, text, [[{ text: 'Pay Now ↗', url: made.paymentUrl, style: 'success' }]]));
}

/* ───────────── paying for a plan ───────────── */

const findPlan = (ctx, planId) => planOf(ctx.pool, ctx.bot, ctx.user, planId);

// The plan a customer picked, with the two ways to pay for it.
// The wallet button carries only the total (the balance is in the message): a long name makes Telegram draw every button wider than the message.
// Owner's rule (2026-12-19): there is no Confirm step. Pay with Wallet buys at once, so this screen already shows the final price
// (after the customer's coupon) and its button carries a one-time code: a second press of the same button buys nothing more.
async function planScreen(ctx, planId) {
  const found = await findPlan(ctx, planId);
  if (!found) return shopScreen(ctx);
  const { product, plan } = found; const back = [red('Back', `prod:${product.id}`)];
  if (product.maintenance) return show(ctx, `${header('🛠', 'UNDER MAINTENANCE')}\n\nThis product is under maintenance right now. Please check back soon.`, [back]);
  const guild = plan.guild ? guildFor(ctx, plan) : '';
  if (plan.guild && !guild) return askGuild(ctx, found);
  const coupon = await bestCoupon(ctx.pool, ctx.bot.id, ctx.user.tg_user_id);
  const total = rupees(coupon ? couponPricePaise(plan.paise, coupon.percent, plan.floor) : plan.paise);
  const nonce = await newBuyNonce(ctx.pool, ctx.bot.id, ctx.user.tg_user_id);
  const price = salePriceHtml(plan); const wallet = rupees(ctx.user.wallet_paise);
  const text = [`🎮 <b>${escapeHtml(product.name.toUpperCase())}</b>`, DIVIDER, `— 🔹 ${escapeHtml(plan.label)}`, '— 📊 Status: ✅ Online', `— 💵 Price: ${price}`, '',
    ...(guild ? [`🛡 Guild ID: <code>${guild}</code>`, '📦 Quantity: <b>1 launch</b>'] : ['📦 Quantity: <b>1 key</b>']), ...(coupon ? [`🎟️ Coupon: <code>${escapeHtml(coupon.code)}</code> (−${coupon.percent}%)`] : []), `💰 Your total: <b>${total}</b>`, `👛 Wallet: ${wallet}`, '', 'Choose a payment method:'].join('\n');
  return show(ctx, text, [[blue(`Pay with Wallet (${total})`, `buy:${plan.id}:${nonce}`)], [green('Pay with UPI (INR)', `payu:${plan.id}`)],
    ...(guild ? [[blue('Change Guild ID', `gid:${plan.id}`)]] : []), back]);
}

/* Guild Glory: the plan is a launch for a Guild ID, so the bot asks for the Guild ID before any payment. */

// The Guild ID this customer typed for this plan, or '' when they have not yet.
const guildFor = (ctx, plan) => ctx.user.glory_plan_id === plan.id && /^\d{1,30}$/.test(ctx.user.glory_guild_id) ? ctx.user.glory_guild_id : '';

async function askGuild(ctx, found, problem = '') {
  const { product, plan } = found;
  await ctx.pool.query("UPDATE bot_users SET input_state='guild',glory_plan_id=$3,glory_guild_id='' WHERE bot_id=$1 AND tg_user_id=$2", [ctx.bot.id, ctx.user.tg_user_id, plan.id]);
  ctx.user.glory_plan_id = plan.id; ctx.user.glory_guild_id = '';
  const text = [`🚀 <b>${escapeHtml(product.name.toUpperCase())}</b>`, DIVIDER, `— 🔹 ${escapeHtml(plan.label)}`, `— 💵 Price: ${rupees(plan.paise)}`, '', ...(problem ? [`❌ ${escapeHtml(problem)}`, ''] : []),
    '🛡 Send your <b>Guild ID</b> (numbers only).', 'ⓘ Set guild approval to <b>No approval required</b> so the bots can join.'].join('\n');
  return show(ctx, text, [[red('Back', `prod:${product.id}`)]]);
}
async function changeGuild(ctx, planId) {
  const found = await findPlan(ctx, planId);
  return found?.plan.guild && !found.product.maintenance ? askGuild(ctx, found) : planScreen(ctx, planId);
}

// The customer typed a Guild ID: the real shop is asked whether it can be used before the customer is allowed to pay.
async function guildTyped(ctx, text) {
  const found = ctx.user.glory_plan_id ? await findPlan(ctx, ctx.user.glory_plan_id) : null;
  if (!found?.plan.guild || found.product.maintenance) return shopScreen(ctx);
  if (!/^\d{4,20}$/.test(text)) return askGuild(ctx, found, 'Enter a valid Guild ID (numbers only).');
  let check;
  try {
    // A bot on the real admin shop's API asks with its owner's own token.
    const cfg = found.plan.ref ? await directConfig(ctx.pool, ctx.bot) : await upstreamConfig(ctx.pool);
    check = await upstreamCall(cfg, 'GET', `/glory?guild_id=${encodeURIComponent(text)}`, null, ctx.fetcher);
  }
  catch { return askGuild(ctx, found, 'The Guild ID could not be checked right now. Please send it again in a moment.'); }
  if (!check?.valid) return askGuild(ctx, found, typeof check?.message === 'string' && check.message ? check.message.slice(0, 200) : 'This Guild ID cannot be used.');
  await ctx.pool.query('UPDATE bot_users SET glory_guild_id=$3 WHERE bot_id=$1 AND tg_user_id=$2', [ctx.bot.id, ctx.user.tg_user_id, text]);
  ctx.user.glory_guild_id = text;
  return planScreen(ctx, found.plan.id);
}

const insufficient = (ctx, need, have, back) => show(ctx, [header('❌', 'INSUFFICIENT BALANCE'), '', `— 💵 Need: ${rupees(need)}`, `— 💰 Have: ${rupees(have)}`, '', 'Add balance to your wallet and try again.'].join('\n'),
  [[green('Add Balance', 'addbal')], [red('Back', back)]]);

// Contact Admin: a link to the support username the bot owner saved, else the bot's own Support page.
const contactRow = settings => {
  const admin = String(settings?.support_username ?? '').replace(/^@/, '');
  return [/^\w{4,64}$/.test(admin) ? { text: '📞 Contact Admin', url: `https://t.me/${admin}`, style: 'primary' } : blue('📞 Contact Admin', 'support')];
};
// Told only after the customer paid: the product is out of stock and where the money is now.
// Owner's rule (2026-12-19): this message has exactly one button under it, Contact Admin.
// Owner's wording (2026-12-19): the money line, then "Please check back later or contact admin." right under it; a whole amount is written without paise (₹35).
const plainRupees = paise => (Number(paise) % 100 === 0 ? `₹${Number(paise) / 100}` : rupees(paise));
const RETURNED = paise => `Your ${plainRupees(paise)} has been returned to your wallet.`;
const outOfStockText = money => ['📦 <b>Out of Stock!</b>', DIVIDER, 'This product is currently out of stock.', '', money, 'Please check back later or contact admin.'].join('\n');
// What the customer is told about one purchase: the key, a wait, or their money back.
export function purchaseMessage(outcome, settings, design = null) {
  const p = outcome.purchase; const contact = contactRow(settings);
  if (p.guild_id && outcome.state !== 'refunded') {
    const done = outcome.state === 'completed';
    return { text: [done ? header('✅', 'GLORY LAUNCH DONE') : header('⏳', 'LAUNCH REQUEST RECEIVED'), '', `📦 ${escapeHtml(p.item.toUpperCase())}`, `🛡 Guild ID: <code>${escapeHtml(p.guild_id)}</code>`, `💵 Paid: ${rupees(p.price_paise)}`, '',
      ...(done ? ['Your launch is complete.'] : ['Your launch request has been sent. You will get a message here when it is done.', 'Please do not buy the same plan again while you wait.'])].join('\n'), keyboard: done ? [BACK_MENU] : [[blue('Check Status', 'gst')], BACK_MENU] };
  }
  if (outcome.state === 'completed') {
    // Every delivered key (UPI or wallet) is the "Key message" of the bot's design (design.js): the standard wording, or the bot owner's own.
    // Owner's rule (2026-12-22): it has no button under it. `item` is "Product — Plan"; in the standard text the key is in <code> so a tap copies it.
    const cut = p.item.lastIndexOf(' — ');
    const product = cut < 0 ? p.item : p.item.slice(0, cut); const plan = cut < 0 ? '' : p.item.slice(cut + 3);
    const look = screenLook(design?.bot, 'key', Boolean(design?.standard));
    const shop = design?.bot ? shopName(design.bot) : '';
    // An item without a plan takes the lines that name the plan away with it; so does an order with no number to name.
    const words = orderWords(p);
    const missing = [...(plan ? [] : ['plan']), ...(words.order_no ? [] : ['order_no', 'order_ref'])];
    const text = missing.reduce((t, word) => t.replace(new RegExp(`^.*\\{${word}\\}.*\\n?\\n?`, 'gm'), ''), look.text);
    return { text: screenText({ ...look, text }, { ...words, product, PRODUCT: product.toUpperCase(), plan, key: p.key_text, paid: rupees(p.price_paise), shop, SHOP: shop.toUpperCase() }, design?.book ?? null), keyboard: undefined, custom: look.custom };
  }
  if (outcome.state === 'pending') return { text: [header('⏳', 'ORDER PROCESSING / PENDING'), '', 'Your payment has been received, but the supplier is taking longer than usual to generate your key. Our team has been alerted and your key will be delivered shortly. Your funds are 100% safe.', '', `📦 ${escapeHtml(p.item.toUpperCase())}`, `💵 Paid: ${rupees(p.price_paise)}`,
    `🧾 Order ID: <code>${escapeHtml(orderRef(p.id))}</code>`, '📊 Status: <b>Pending — awaiting confirmation</b>', '',
    'Your key will be sent to you here as soon as it is ready.', 'Please do not buy the same plan again while you wait. Contact admin if you need help.'].join('\n'), keyboard: [contact, BACK_MENU] };
  // A key order that was paid and could not be delivered: the customer is told it is out of stock, with the money back in the wallet.
  if (!p.guild_id) return { text: outOfStockText(RETURNED(p.price_paise)), keyboard: [contact] };
  return { text: [header('❌', 'PURCHASE FAILED'), '', `📦 ${escapeHtml(p.item.toUpperCase())}`, '', 'This plan could not be delivered right now.',
    `💼 ${rupees(p.price_paise)} is back in your wallet. Balance: ${rupees(outcome.wallet)}`].join('\n'), keyboard: [contact, [green('Shop Now', 'shop')], BACK_MENU] };
}
// After a UPI payment for a plan: the money is in the wallet, then the plan is bought from it.
export function paidPlanMessage(deposit, outcome, settings, design = null) {
  if (outcome.state !== 'kept') return purchaseMessage(outcome, settings, design);
  if (outcome.problem === 'stock') return { text: outOfStockText(`Your ${plainRupees(deposit.amount_paise)} has been added to your wallet.`), keyboard: [contactRow(settings)] };
  const why = outcome.problem === 'short' ? 'The price changed, so the plan was not bought.' : 'This plan is not available right now, so it was not bought.';
  return { text: `${depositPaidText(deposit.amount_paise, outcome.wallet ?? 0)}\n\n⚠️ ${why} Your money is safe in your wallet.`, keyboard: [[green('Shop Now', 'shop')], BACK_MENU] };
}

/**
 * Sends what `build(design)` makes, in the bot's own design of the key message. `sendIt(message)` sends one message.
 * A design Telegram refuses can never keep a paid key from its customer: the standard key message is sent instead and the owner is told in the bot's log.
 */
export async function tellResult(pool, bot, build, sendIt) {
  const look = screenLook(bot, 'key');
  if (!look.custom) return sendIt(build({ bot }));
  const made = build({ bot, book: usesEmojis(look) ? await emojiBook(pool, bot.id).catch(() => null) : null });
  try { return await sendIt(made); }
  catch (error) {
    if (!made.custom) throw error;
    await logEvent(pool, bot.id, `Your design for the key message could not be sent, so the standard one was used: ${error.message}`.slice(0, 480)).catch(() => {});
    return sendIt(build({ bot, standard: true }));
  }
}

// Result messages (out of stock, a waiting order, a key) are always new messages, so the customer gets a notification
// and keeps a record. The bubble that was pressed only loses its buttons; a bubble that cannot be edited is left alone.
// Owner's rule (2026-12-19): Out of Stock never changes the bubble that was pressed; it stays exactly as it was.
async function closeBubble(ctx, text) {
  if (ctx.messageId === undefined) return;
  try { await ctx.tg('editMessageText', { ...message(ctx, text), message_id: ctx.messageId }); } catch { /* too old or not a text bubble */ }
}
const SEE_BELOW = '🛒 <b>Order checked.</b> The details are in the new message below.';

async function buyPlan(ctx, arg) {
  const [planId, nonce = ''] = arg.split(':');
  const reserved = await reservePurchase(ctx.pool, ctx.bot, ctx.user.tg_user_id, planId, nonce);
  // A button that was already used (a double press, or an old bubble) buys nothing: the plan is shown again with a fresh button.
  if (reserved.problem === 'stale') return planScreen(ctx, planId);
  if (reserved.problem === 'guild') return planScreen(ctx, planId);
  if (reserved.problem === 'short') return insufficient(ctx, reserved.price, reserved.wallet, /^[0-9a-f-]{36}$/.test(planId) ? `plan:${planId}` : 'shop');
  if (reserved.problem === 'stock') return send(ctx, outOfStockText(RETURNED(reserved.price)), [contactRow(ctx.settings)]);
  if (reserved.problem) return show(ctx, `${header('❌', 'PURCHASE FAILED')}\n\nThis plan is no longer available.`, [[red('Back', 'shop')]]);
  const outcome = await fulfilPurchase(ctx.pool, ctx.fetcher, ctx.bot, reserved.purchase);
  // The plan bubble becomes a short receipt; the key, the wait or the refund comes in a message of its own.
  const outOfStock = outcome.state === 'refunded' && !outcome.purchase.guild_id;
  if (!outOfStock) await closeBubble(ctx, outcome.state === 'completed' && !outcome.purchase.guild_id
    ? [`✅ <b>Paid ${rupees(outcome.purchase.price_paise)} from your wallet.</b>`, `💼 New balance: ${rupees(outcome.wallet)}`].join('\n') : SEE_BELOW);
  return tellResult(ctx.pool, ctx.bot, design => purchaseMessage(outcome, ctx.settings, design), done => send(ctx, done.text, done.keyboard));
}

async function payWithUpi(ctx, planId) {
  const found = await findPlan(ctx, planId);
  if (!found || found.product.maintenance) return planScreen(ctx, planId);
  const guild = found.plan.guild ? guildFor(ctx, found.plan) : '';
  if (found.plan.guild && !guild) return askGuild(ctx, found);
  // Owner's report (2026-12-22): a ₹0.75 plan could not be paid by UPI, because no UPI payment is under ₹1.
  return payScreen(ctx, Math.max(found.plan.paise, MIN_DEPOSIT_PAISE), false, { planId: found.plan.id, guildId: guild, pricePaise: found.plan.paise, title: `${found.product.name.toUpperCase()} (${found.plan.label})` });
}

async function depositStatus(ctx, id) {
  const deposit = /^[0-9a-f-]{36}$/.test(id) ? (await ctx.pool.query('SELECT * FROM bot_deposits WHERE id=$1 AND bot_id=$2 AND tg_user_id=$3', [id, ctx.bot.id, ctx.user.tg_user_id])).rows[0] : null;
  if (!deposit) return addBalanceScreen(ctx);
  const seen = await checkDeposit(ctx.pool, ctx.fetcher, ctx.bot, deposit);
  if (seen.state === 'paid') {
    if (seen.credited && deposit.plan_id) {
      const outcome = await buyAfterPayment(ctx.pool, ctx.fetcher, ctx.bot, ctx.user.tg_user_id, deposit.plan_id, deposit.guild_id);
      return tellResult(ctx.pool, ctx.bot, design => paidPlanMessage(deposit, outcome, ctx.settings, design), done => send(ctx, done.text, done.keyboard));
    }
    const wallet = seen.wallet ?? (await ctx.pool.query('SELECT wallet_paise FROM bot_users WHERE bot_id=$1 AND tg_user_id=$2', [ctx.bot.id, ctx.user.tg_user_id])).rows[0].wallet_paise;
    return send(ctx, depositPaidText(deposit.amount_paise, wallet), [BACK_MENU]);
  }
  if (seen.state === 'expired') { const gone = seen.unconfirmed ? depositUnconfirmedMessage(deposit) : depositExpiredMessage(deposit); return send(ctx, gone.text, gone.keyboard); }
  return send(ctx, '⏳ Payment not received yet. It can take a minute after you pay — your balance is added automatically.');
}

async function supportScreen(ctx) {
  const admin = String(ctx.settings.support_username ?? '').replace(/^@/, '');
  // Chat With Admin exists only when the owner saved a support username.
  return paint(ctx, 'support', { shop: ctx.shopName, SHOP: ctx.shopName.toUpperCase() }, { special: { chat: /^\w{4,64}$/.test(admin) ? { url: `https://t.me/${admin}` } : null } });
}

/* ───────────── routing ───────────── */

// The referrer is saved on the first start only, and must be another existing customer of the same bot.
async function loadUser(pool, bot, from, referrer = null) {
  // xmax is 0 only on a row that was just inserted: that is a customer's very first message to this bot.
  const { is_new: isNew, ...user } = (await pool.query(`INSERT INTO bot_users(bot_id,tg_user_id,name,username,referred_by) VALUES ($1,$2,$3,$4,
    (SELECT r.tg_user_id FROM bot_users r WHERE r.bot_id=$1 AND r.tg_user_id=$5::bigint AND r.tg_user_id<>$2))
    ON CONFLICT (bot_id,tg_user_id) DO UPDATE SET name=EXCLUDED.name,username=EXCLUDED.username RETURNING *,(xmax = 0) AS is_new`,
  [bot.id, from.id, String(from.first_name ?? '').slice(0, 200), String(from.username ?? '').slice(0, 64), referrer])).rows[0];
  if (isNew && bot.alerts_allowed) await queueAlert(pool, bot.id, 'new_user', user.tg_user_id, user.tg_user_id);
  return user;
}

// Blocked customers and a shop in maintenance get one message and nothing else. The bot's own admin is never locked out by maintenance.
async function gate(ctx) {
  if (ctx.user.is_banned) { await send(ctx, '🚫 Your account is blocked. Please contact support.'); return true; }
  if (ctx.settings.bot_maintenance === '1' && !isAdmin(ctx)) {
    await send(ctx, [header('🛠️', 'UNDER MAINTENANCE'), '', 'The shop is closed for a short while. Please come back soon.'].join('\n')); return true;
  }
  return false;
}

function route(ctx, action, arg) {
  if (ADMIN_ACTIONS.has(action)) return isAdmin(ctx) ? adminAction(ctx, action, arg) : mainMenu(ctx);
  switch (action) {
    case 'shop': return shopScreen(ctx);
    case 'cat': return shopScreen(ctx, arg);
    case 'prod': return productScreen(ctx, arg);
    case 'plan': return planScreen(ctx, arg);
    case 'payw': return planScreen(ctx, arg);   // a Pay with Wallet button from before the Confirm step was removed
    case 'payu': return payWithUpi(ctx, arg);
    case 'buy': return buyPlan(ctx, arg);
    case 'gid': return changeGuild(ctx, arg);
    case 'profile': return profileScreen(ctx);
    case 'keys': return keysScreen(ctx);
    case 'gst': return launchesScreen(ctx);
    case 'addbal': return addBalanceScreen(ctx);
    case 'amt': { const paise = parseAmountPaise(arg); return paise === null ? addBalanceScreen(ctx) : payScreen(ctx, paise, false); }
    case 'amtc': return send(ctx, '✍️ Send the amount in INR (numbers only, minimum ₹1):', [CANCEL]);
    case 'dep': return depositStatus(ctx, arg);
    case 'orders': return historyScreen(ctx);
    case 'ref': return referralScreen(ctx);
    case 'spin': return spinScreen(ctx);
    case 'spinnow': return doSpin(ctx);
    case 'howto': return howToScreen(ctx);
    case 'hv': return guideVideoAction(ctx, arg);
    case 'top': return topBuyersScreen(ctx);
    case 'svcs': return paint(ctx, 'svcs');
    case 'reseller': return resellerScreen(ctx);
    case 'rslc': return resellerConfirm(ctx);
    case 'rslb': return resellerBuy(ctx);
    case 'support': return supportScreen(ctx);
    case 'tkt': return openTicket(ctx);
    default: return mainMenu(ctx);
  }
}

// Handles one Telegram update for one hosted bot. `tg(method, body)` is already bound to that bot's token.
export async function handleUpdate(pool, bot, update, tg, fetcher = fetch, options = {}) {
  if (!update || typeof update.update_id !== 'number') return;
  const first = await pool.query('INSERT INTO bot_updates(bot_id,update_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [bot.id, update.update_id]);
  if (!first.rowCount) return;
  const cb = update.callback_query;
  const msg = cb ? cb.message : update.message;
  const from = cb ? cb.from : msg?.from;
  if (cb && String(cb.data ?? '').startsWith('pm:')) {
    await tg('answerCallbackQuery', { callback_query_id: cb.id, text: '🛠️ This product is under maintenance. Please check back soon.', show_alert: true }).catch(() => {});
    return;
  }
  if (cb) tg('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {});
  // In a group the bot only answers its own admin's /id, with the numbers the Purchase notifications screen asks for.
  if (!cb && (msg?.chat?.type === 'group' || msg?.chat?.type === 'supergroup')) {
    if (bot.notify_allowed && /^\/id(@\w+)?$/.test(String(msg.text ?? '').trim()) && isOwner(bot, from?.id)) {
      const topic = msg.is_topic_message && msg.message_thread_id ? msg.message_thread_id : null;
      await tg('sendMessage', { chat_id: msg.chat.id, ...(topic ? { message_thread_id: topic } : {}), parse_mode: 'HTML',
        text: [`Group ID: <code>${msg.chat.id}</code>`, topic ? `Topic ID: <code>${topic}</code>` : 'Topic ID: none (leave it empty)'].join('\n') }).catch(() => {});
    }
    return;
  }
  if (!msg || msg.chat?.type !== 'private' || !from || typeof from.id !== 'number') return;
  const settings = bot.settings ?? {};
  const text = cb ? '' : String(msg.text ?? '').trim();
  const invited = /^\/start(?:@\w+)?\s+ref_(\d{1,15})$/.exec(text);   // a referral link: t.me/<bot>?start=ref_<id>
  const ctx = { pool, bot, tg, fetcher, settings, spinDelay: options.spinDelay ?? 0, payBase: options.payBase ?? '', chatId: msg.chat.id, user: await loadUser(pool, bot, from, invited ? invited[1] : null),
    shopName: String(settings.store_display_name || bot.name), ...(cb ? { messageId: msg.message_id } : {}) };
  if (await gate(ctx)) return;
  const [action = '', arg = ''] = String(cb?.data ?? '').split(/:(.*)/s);
  // The bot waits for typed text only right after a button that asks for it; any other button or command ends the wait.
  const waiting = ctx.user.input_state; const next = !cb ? '' : action === 'amtc' ? 'amount' : isAdmin(ctx) ? adminWait(action, arg) : '';
  if (waiting !== next) await pool.query('UPDATE bot_users SET input_state=$3 WHERE bot_id=$1 AND tg_user_id=$2', [bot.id, ctx.user.tg_user_id, next]);
  if (cb) return route(ctx, action, arg);
  // Right after the Broadcast button, a photo, video or file from the admin is the broadcast itself (not the How To Buy video).
  if (isAdmin(ctx) && isBroadcastMedia(waiting, msg)) return broadcastMedia(ctx, msg);
  // Right after Message User and the customer's ID, whatever the admin sends next is the message for that one customer.
  if (isAdmin(ctx) && isUserMessage(waiting, msg)) return userMessage(ctx, waiting, msg);
  if (msg.video && isAdmin(ctx)) return offerGuideVideo(ctx, msg.video);
  // Premium emojis the bot admin sends (while the bot is not waiting for a typed answer) are kept for the owner's design.
  if (isAdmin(ctx) && !waiting) { const found = emojisInMessage(msg); if (found.length) return keepEmojis(ctx, found, repeatsInMessage(msg)); }
  if (isAdmin(ctx) && await adminText(ctx, waiting, text, msg)) return;
  if (waiting === 'guild' && text && !text.startsWith('/')) return guildTyped(ctx, text);
  if (waiting === 'amount' && text && !text.startsWith('/')) {
    const paise = parseAmountPaise(text);
    if (paise === null) {
      await pool.query("UPDATE bot_users SET input_state='amount' WHERE bot_id=$1 AND tg_user_id=$2", [bot.id, ctx.user.tg_user_id]);
      return send(ctx, '❌ Send a valid amount in INR, for example <code>150</code>.', [CANCEL]);
    }
    return payScreen(ctx, paise, true);
  }
  // Plain text with no step in progress continues the customer's newest open ticket, as in the demo bot.
  if (text && !text.startsWith('/')) {
    const ticket = await latestOpenTicket(ctx);
    if (ticket) return ticketMessage(ctx, ticket, text);
  }
  return mainMenu(ctx, true);
}

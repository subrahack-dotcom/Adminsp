// The bot owner's own look for their bot. Each screen listed here has a standard text and standard buttons (the owner's demo bot);
// a bot owner may rewrite the text and rename, recolour, move or hide the buttons from Manage My Shop → Design.
// Owner's rules: design only. A button keeps doing what it always did, and every screen that was never redesigned looks exactly as
// the standard one. Owner's rule (2026-12-21): the one kind of button an owner may add is a link button (ids link1..link9, at most
// MAX_LINKS on a screen), which only opens the https:// link its owner gave it.
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { DIVIDER, escapeHtml } from './format.js';
import { BUTTON_COLORS, buttonLook } from './notify.js';
import { emojiChoices, emojiHtml, emojiIcon, emojiView, EMOJI_LIMIT_LOW, fetchMissingPictures, loadEmojiPack, pictureCount, removeEmojis, setEmojiChoices, setEmojiMax } from './emojis.js';
import { emojisIn } from './auto-emojis.js';
import { ALERT_DESIGN_KEY, alertDesign, alertDesignView, alertEmojis, withAlertDesign } from './alerts.js';
import { readSettings, writeSetting } from '../settings.js';
import { BUTTON_FONT_IDS } from './fonts.js';
import { productsLayout } from './layout.js';

/** 'none' is a button as Telegram draws it by itself. */
export const DESIGN_COLORS = ['none', ...BUTTON_COLORS];
export const MAX_LABEL = 40;
export const MAX_PER_ROW = 2;
const MAX_TEXT = 1500;
export const MAX_LINKS = 5;
const MAX_URL = 300;
const LINK_ID = /^link[1-9]$/;
const isLink = value => { try { return value.length <= MAX_URL && new URL(value).protocol === 'https:'; } catch { return false; } };

const head = (emoji, title) => `${emoji} <b>${title}</b>\n${DIVIDER}`;
// `data` is what the button sends when pressed (its action in screens.js); `opens` names the screen of this list it leads to.
const btn = (id, label, color, data, opens = '') => ({ id, label, color, data, opens });
const BACK = { ...btn('back', 'Back', 'red', 'menu', 'menu'), locked: true };
// My Keys is opened from My Profile, so its Back goes there.
const BACK_PROFILE = { ...btn('back', 'Back', 'red', 'profile', 'profile'), locked: true };
// A product is opened from the Shop, so its Back goes there.
const BACK_SHOP = { ...btn('back', 'Back', 'red', 'shop', 'shop'), locked: true };
// Made-up plans for the website preview of the Product screen.
const SAMPLE_PLANS = [{ plan: '1 Day', price: '₹35.00' }, { plan: '7 Days', price: '₹150.00' }, { plan: '30 Days', price: '₹450.00' }];
/**
 * The one button of the Product screen that the bot repeats: one copy for every plan of the product, each opening its own plan.
 * `repeat` are the made-up copies of the preview, `needs` the {word} its name must keep so customers can tell the plans apart.
 */
const PLAN_BUTTON = { ...btn('plan', '{plan} — {price}', 'green', ''), locked: true, needs: 'plan', repeat: SAMPLE_PLANS,
  note: "Your bot shows one button like this for every plan of the product. {plan} becomes the plan's name and {price} its price, so keep {plan} in the name." };

/** The words a text may carry in {braces}: what it means for the owner, and a made-up value for the preview. */
const FIELDS = {
  shop: ['your shop name', bot => shopName(bot)], SHOP: ['your shop name in capital letters', bot => shopName(bot).toUpperCase()],
  name: ["the customer's name", () => 'Rahul'], id: ["the customer's Telegram ID", () => '555000111'], balance: ["the customer's wallet balance", () => '₹250.00'],
  orders: ['how many orders the customer made', () => '4'], spent: ['all money the customer spent', () => '₹796.00'], deposited: ['all money the customer added', () => '₹1000.00'],
  ref_balance: ["referral money from before it went straight to the wallet; its line is left out when there is none", () => '₹12.00'], joined: ['the day the customer joined', () => '15 Dec 2026'], account: ['Standard or Reseller account', () => '👤 Standard account'],
  percent: ['your referral commission', () => '1'], referrals: ['how many people the customer invited', () => '3'], earned: ['what the customer earned from referrals', () => '₹24.00'],
  deposits: ['how many times the customer added money', () => '2'], month: ['the running month', () => 'December 2026'],
  price: ['your reseller upgrade price', () => '₹250.00'], bot: ["your bot's username", bot => bot?.bot_username || 'yourbot'],
  product: ["the product's name", () => 'Product One'], PRODUCT: ["the product's name in capital letters", () => 'PRODUCT ONE'],
  plans: ['the list of plans with their prices', () => SAMPLE_PLANS.map(p => `✅ ${p.plan}\n— 💰 Price: ${p.price}\n`).join('\n')],
  order_no: ["the order's number in your bot (#1, #2 …)", () => '#12'], order_ref: ['the long Order ID', () => 'ORD-4D5C5A391C90D9D5'],
  item: ['the product and plan bought', () => 'PRODUCT ONE — 1 DAY'], day: ['the day of the order (IST)', () => '19 Oct 2026'],
  plan: ["the plan's name", () => '1 Day'], key: ['the key the customer bought', () => 'ABCD-1234-EFGH'], paid: ['what the customer paid', () => '₹35.00'],
  date: ['the day and time the customer bought it (IST)', () => '2026-10-19 00:28:47'],
  link: ["the customer's own invite link", bot => `https://t.me/${bot?.bot_username || 'yourbot'}?start=ref_555000111`],
};
export const shopName = bot => String(bot?.settings?.store_display_name || bot?.name || 'My Shop');

/** Every screen a bot owner can restyle. `sample` rows only show in the website preview: the bot makes those buttons itself. */
export const SCREENS = [
  { id: 'menu', title: 'Start menu', note: 'The first thing a customer sees after pressing Start.', fields: ['SHOP', 'shop', 'name'],
    text: ['🏧 — <b>{SHOP}</b> — 🏧', '', '👋 Hello, {name}!', '', '🔑 Premium digital keys, instant delivery.', '',
      '— 🛍️ Wide product catalog', '— ⚡ Instant key delivery', '— 💳 100% secure payments', '— 🎁 Referrals & spin-to-win', '— 🛡️ 24/7 admin support', '', 'Tap any button below to begin.'].join('\n'),
    buttons: [btn('shop', 'Shop Now', 'green', 'shop', 'shop'), btn('profile', 'My Profile', 'green', 'profile', 'profile'), btn('addbal', 'Add Balance', 'green', 'addbal', 'addbal'),
      btn('orders', 'All Orders', 'blue', 'orders', 'orders'), btn('ref', 'Referral', 'blue', 'ref', 'ref'), btn('spin', 'Lucky Spin', 'green', 'spin', 'spin'), btn('howto', 'How To Buy', 'green', 'howto', 'howto'),
      btn('top', 'Top Buyers', 'red', 'top', 'top'), btn('svcs', 'Services', 'green', 'svcs', 'svcs'), btn('reseller', 'Unlock Reseller', 'green', 'reseller', 'reseller'), btn('support', 'Support', 'blue', 'support', 'support')],
    rows: [['shop'], ['profile', 'addbal'], ['orders', 'ref'], ['spin', 'howto'], ['top'], ['svcs'], ['reseller', 'support']] },
  { id: 'shop', title: 'Shop', note: 'The top of the product list. Your products and categories appear as buttons by themselves.', fields: ['SHOP', 'shop'],
    text: `🏧 <b>{SHOP}</b>\n${DIVIDER}\n<i>Pick a product:</i>`, buttons: [BACK], rows: [['back']],
    sample: [[{ label: 'PRODUCT ONE', color: 'blue', opens: 'product' }, { label: 'PRODUCT TWO', color: 'blue', opens: 'product' }]] },
  { id: 'product', title: 'Product', note: 'What a customer sees after tapping a product in the Shop: its plans and prices. The same design is used for every product.', fields: ['PRODUCT', 'product', 'plans'],
    text: ['🔑 <b>{PRODUCT}</b>', DIVIDER, '', '📊 <b>PLANS & PRICING:</b>', DIVIDER, '', '{plans}', '🎯 <b>SELECT YOUR PLAN:</b>', DIVIDER].join('\n'),
    buttons: [PLAN_BUTTON, BACK_SHOP], rows: [['plan'], ['back']] },
  { id: 'profile', title: 'My Profile', note: "The customer's own account page.",
    fields: ['id', 'name', 'balance', 'orders', 'spent', 'deposited', 'ref_balance', 'joined', 'account'],
    text: [head('👤', 'MY PROFILE'), '— 🆔 ID: <code>{id}</code>', '— 📛 Name: {name}', '— 💼 Balance: {balance}', '— 📦 Orders: {orders}', '— 💎 Lifetime spent: {spent}',
      '— 📥 Total deposited: {deposited}', '— 🎁 Ref Balance: {ref_balance}', '— 📅 Joined: {joined} IST', '', '{account}'].join('\n'),
    buttons: [btn('addbal', 'Add Balance', 'green', 'addbal', 'addbal'), btn('keys', 'My Keys', 'green', 'keys', 'keys'), BACK], rows: [['addbal', 'keys'], ['back']] },
  { id: 'addbal', title: 'Add Balance', note: 'Where a customer picks how much money to add. The amount buttons appear by themselves.', fields: [],
    text: [head('💳', 'ADD BALANCE'), '', '🇮🇳 UPI India Payment', '✅ Select an INR amount below:'].join('\n'),
    buttons: [btn('custom', 'Custom Amount (INR)', 'green', 'amtc'), BACK], rows: [['custom'], ['back']],
    sample: [['₹10', '₹20'], ['₹50', '₹100'], ['₹200', '₹500']].map(row => row.map(label => ({ label, color: 'green' }))) },
  { id: 'ref', title: 'Referral', note: 'The invite page with the customer\'s own link.', fields: ['percent', 'referrals', 'earned', 'ref_balance', 'link'],
    text: [head('🎁', 'REFERRAL PROGRAM'), '💰 Earn {percent}% commission on every purchase made by your referrals.', '', '📊 <b>Your Stats</b>', '👥 Referrals: {referrals}', '💵 Earned: {earned} (added to your wallet)',
      '💼 Ref balance: {ref_balance}', '', '🔗 <b>Your link</b>', '<code>{link}</code> (tap to copy)', '', '📤 Share & earn!'].join('\n'),
    buttons: [btn('share', 'Share Now ↗', 'green', ''), BACK], rows: [['share'], ['back']] },
  { id: 'spin', title: 'Lucky Spin', note: 'Shown while Lucky Spin is switched on in Payment → Switches.', fields: ['balance'],
    text: [head('🎰', 'LUCKY SPIN'), '🎡 Spin the wheel for rewards!', '🎁 <b>Possible prizes:</b>', '— 💰 Free balance', '— 🎟️ Discount coupon', '— 😅 Better luck tomorrow', '',
      '— ⏰ 1 FREE spin per day', '— 💼 Your balance: {balance}', '', "🍀 Try your luck — it's free!"].join('\n'),
    buttons: [btn('spin', 'Spin Now', 'green', 'spinnow'), BACK], rows: [['spin'], ['back']] },
  { id: 'howto', title: 'How To Buy', note: 'The words above your guide video.', fields: [], max: 800,
    text: [head('📖', 'HOW TO USE — VIDEO GUIDE'), '', 'Follow the video guide to learn how to purchase and use products.'].join('\n'), buttons: [BACK], rows: [['back']] },
  { id: 'support', title: 'Support', note: 'The help page. Chat With Admin shows only when a support username is saved in Payment → Shop details.', fields: ['SHOP', 'shop'],
    text: ['🛟 <b>{SHOP} — Support</b>', '', '🎧 Our team is here to help you.', '', '<b>We can assist with:</b>', '— 🔑 Orders & key delivery', '— 💰 Payments & balance', '— ❓ Product questions',
      '— ⚙️ Any other issue', '', '⏱️ Typical reply time: within a few hours.', '', '👇 Tap a button below to contact us directly.', '', '🎫 Open a support ticket to message our team inside this bot.'].join('\n'),
    buttons: [btn('chat', 'Chat With Admin ↗', 'green', ''), btn('ticket', 'Open Ticket', 'blue', 'tkt'), BACK], rows: [['chat'], ['ticket'], ['back']] },
  // Owner's rule (2026-12-22): My Keys reads as the owner's "MY ORDERS" list, and a bot owner may reword both its top and each order's lines.
  { id: 'keys', title: 'My Keys', note: "The customer's bought keys. This is the top of the list; every key appears under it by itself, written as \"My Keys — one order\".", fields: [],
    text: '🛍️ ━━ MY ORDERS ━━ 🛍️', buttons: [btn('glory', 'Glory Status', 'blue', 'gst'), BACK_PROFILE], rows: [['glory'], ['back']] },
  // One bought key in the My Keys list; the bot repeats it for every key. `must`: without {key} the list would show no keys.
  { id: 'keyline', title: 'My Keys — one order', note: 'How each bought key is written in the My Keys list. Your bot repeats these lines once for every key the customer bought, newest first.',
    fields: ['order_no', 'order_ref', 'product', 'PRODUCT', 'plan', 'key', 'paid', 'date'], must: ['key'], max: 250,
    text: ['🎮 {product}', '   🧾 Order {order_no}', '   ⏳ {plan}', '   🔑 <code>{key}</code>', '   💰 {paid} │ 📅 {date}', '━━━━━━━━━━━━━━━━━━━━━━'].join('\n'), buttons: [], rows: [] },
  { id: 'orders', title: 'All Orders', note: "The customer's history. Their last orders and deposits appear under your message by themselves.", fields: ['spent', 'orders', 'deposited', 'deposits'],
    text: [head('📜', 'ALL HISTORY'), '', '— 💎 Total spent: {spent} ({orders} orders)', '— 📥 Total deposited: {deposited} ({deposits} deposits)'].join('\n'), buttons: [BACK], rows: [['back']] },
  // Owner's rule (2026-12-29): each order in All Orders shows one ID, the bot's own #1, #2 ..., and the bot owner may reword the line.
  { id: 'orderline', title: 'All Orders — one order', note: 'How each order is written in the All Orders list. Your bot repeats these lines once for every order. {order_no} is the short number (#1, #2 …), {order_ref} the long Order ID.',
    fields: ['order_no', 'order_ref', 'item', 'paid', 'day'], max: 250,
    text: ['— 🛒 {day} · {item} · −{paid}', '   🆔 <code>{order_no}</code>'].join('\n'), buttons: [], rows: [] },
  { id: 'top', title: 'Top Buyers', note: "This month's best buyers. The ranking appears under your message by itself.", fields: ['month'],
    text: [head('🏆', 'MONTHLY TOP BUYERS'), '📅 <b>{month} (IST)</b>'].join('\n'), buttons: [btn('refresh', 'Refresh', 'blue', 'top'), BACK], rows: [['refresh'], ['back']] },
  { id: 'svcs', title: 'Services', note: 'Shown while Services is still being set up.', fields: [],
    text: [head('🚀', 'SERVICES'), '', '🛠️ This part of the shop is being set up.', 'Please check back shortly.'].join('\n'), buttons: [BACK], rows: [['back']] },
  { id: 'reseller', title: 'Unlock Reseller', note: 'Shown while the reseller program is open with a price in Payment. A customer who is already a reseller sees only Back.', fields: ['price', 'bot', 'balance'],
    text: [head('💰', 'BECOME A RESELLER TODAY!'), '', '💰 <b>Upgrade Price: {price}</b>', '', '🚀 <b>Instant Reseller Upgrade!</b>', '├ 💰 Pay just {price} once', '├ ⚡ Instant reseller activation',
      '├ 💎 Unlock exclusive seller pricing', '├ 🌐 Best For Your Website And Bots', '├ 💰 Bulk Keys Available', '└ 🚀 Low Prices All', '', DIVIDER, '🚀 <b>No Manual Approval Required!</b>',
      '💰 Pay → ⚡ Instant Upgrade → 🚀 Start Selling', '', '🚀 <b>Bot username:</b> @{bot}', '', '👛 Wallet: {balance}'].join('\n'),
    buttons: [btn('unlock', 'Unlock Reseller ({price})', 'green', 'rslc'), btn('addbal', 'Add Balance', 'green', 'addbal', 'addbal'), BACK], rows: [['unlock'], ['addbal'], ['back']] },
  // Owner's rule (2026-12-22): the key comes in a new message of its own, with no button under it, and a bot owner may reword it.
  // `must` are the {words} the text has to keep: without {key} the customer would pay and get no key.
  { id: 'key', title: 'Key message', note: 'The message your customer gets with their key right after paying. It always comes as a new message, with no buttons under it.',
    fields: ['order_no', 'order_ref', 'product', 'PRODUCT', 'plan', 'key', 'paid', 'shop', 'SHOP'], must: ['key'],
    text: ['✅ Payment Successful!', '🎮 Game: {product}', '⏳ Duration: {plan}', '📦Quantity :1', '🔑 Key: <code>{key}</code>', '🧾 Order: {order_no}', '🙏 Thank you for your purchase!'].join('\n\n'), buttons: [], rows: [] },
];
const byId = new Map(SCREENS.map(s => [s.id, s]));
const maxText = s => s.max ?? MAX_TEXT;
const standardRows = s => s.rows.map(row => row.map(id => { const b = s.buttons.find(x => x.id === id); return { id, label: b.label, color: b.color }; }));
const standard = s => ({ text: s.text, rows: standardRows(s) });

const shape = z.object({ text: z.string().max(5000), rows: z.array(z.array(z.object({ id: z.string().max(20), label: z.string().max(200), color: z.enum(DESIGN_COLORS), icon: z.number().int().min(1).max(999999).optional(), url: z.string().max(2000).optional() }).strict()).max(10)).max(30) }).strict();

/** Checks one screen as the bot owner made it and returns it ready to save. Throws a 400 that says what to fix. */
function checkScreen(s, input) {
  const parsed = shape.safeParse(input);
  if (!parsed.success) throw new ApiError(400, `The ${s.title} screen could not be read. Reload the page and try again.`);
  const text = parsed.data.text.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new ApiError(400, `Write the message for the ${s.title} screen`);
  if (text.length > maxText(s)) throw new ApiError(400, `The ${s.title} message can have at most ${maxText(s)} characters`);
  for (const word of s.must ?? []) if (!text.includes(`{${word}}`)) throw new ApiError(400, `Keep {${word}} in the ${s.title}, so your customer still gets it`);
  // A plain message (the key): nothing is ever under it, not even an owner's link button.
  if (!s.buttons.length) {
    if (parsed.data.rows.some(row => row.length)) throw new ApiError(400, `The ${s.title} has no buttons`);
    return { text, rows: [] };
  }
  const seen = new Set(); let links = 0;
  const rows = parsed.data.rows.filter(row => row.length).map(row => {
    if (row.length > MAX_PER_ROW) throw new ApiError(400, `A line can hold at most ${MAX_PER_ROW} buttons`);
    return row.map(b => {
      const known = s.buttons.find(x => x.id === b.id);
      if (!known && LINK_ID.test(b.id)) {
        // The owner's own link button: a name, a colour and an https:// link, nothing else.
        if (seen.has(b.id)) throw new ApiError(400, `A link button is on the ${s.title} screen twice. Reload the page and try again.`);
        seen.add(b.id);
        if (++links > MAX_LINKS) throw new ApiError(400, `A screen can have at most ${MAX_LINKS} link buttons`);
        const label = b.label.trim(); const url = String(b.url ?? '').trim();
        if (!label) throw new ApiError(400, 'Give every button a name');
        if (label.length > MAX_LABEL) throw new ApiError(400, `A button name can have at most ${MAX_LABEL} characters`);
        if (!isLink(url)) throw new ApiError(400, `The link of "${label}" on the ${s.title} screen must start with https://`);
        return { id: b.id, label, color: b.color, ...(b.icon ? { icon: b.icon } : {}), url };
      }
      if (!known) throw new ApiError(400, `The ${s.title} screen has no button "${b.id}". New buttons cannot be added.`);
      if (seen.has(b.id)) throw new ApiError(400, `"${known.label}" is on the ${s.title} screen twice`);
      seen.add(b.id);
      const label = b.label.trim();
      if (!label) throw new ApiError(400, 'Give every button a name');
      if (label.length > MAX_LABEL) throw new ApiError(400, `A button name can have at most ${MAX_LABEL} characters`);
      if (known.needs && !label.includes(`{${known.needs}}`)) throw new ApiError(400, `Keep {${known.needs}} in the name of the ${s.title} screen's ${known.needs} button, so your customers can tell them apart`);
      // `icon` is the short number of one of the owner's own premium emojis, shown before the name.
      return { id: b.id, label, color: b.color, ...(b.icon ? { icon: b.icon } : {}) };
    });
  });
  // Without its Back button a customer would be stuck on the screen.
  for (const b of s.buttons) if (b.locked && !seen.has(b.id)) throw new ApiError(400, `The ${b.label} button cannot be removed from the ${s.title} screen`);
  if (!rows.length) throw new ApiError(400, `Keep at least one button on the ${s.title} screen`);
  return { text, rows };
}

/** Checks a whole design and returns what is saved: only the screens that differ from the standard design. */
export function cleanDesign(input) {
  const screens = input && typeof input === 'object' && input.screens && typeof input.screens === 'object' && !Array.isArray(input.screens) ? input.screens : null;
  if (!screens) throw new ApiError(400, 'The design could not be read. Reload the page and try again.');
  const out = {};
  for (const [id, value] of Object.entries(screens)) {
    const s = byId.get(id);
    if (!s) throw new ApiError(400, `There is no screen "${String(id).slice(0, 30)}" to design`);
    const made = checkScreen(s, value);
    if (JSON.stringify(made) !== JSON.stringify(standard(s))) out[id] = made;
  }
  return { screens: out };
}

// ---- The shop's default design: the main admin's own version of the screens, copied into every bot when it is created. ----
// Owner's rule (2026-12-19): only a new bot gets it by itself. Bots that already exist keep their design, and a bot owner can change theirs afterwards.
// Owner's rule (2026-12-20): when a bot owner resets a screen on the Design page, it goes back to this default (see designView).
const DEFAULT_KEY = 'bot_default_design';
/** As cleanDesign, but without premium emojis: the default design stays plain, so it reads the same on a bot Telegram does not let use premium emojis. */
export function cleanDefaultDesign(input) {
  const made = cleanDesign(input);
  for (const [id, s] of Object.entries(made.screens)) {
    if (/\{e\d{1,6}\}/.test(s.text) || s.rows.flat().some(b => b.icon)) throw new ApiError(400, `Premium emojis belong to one bot each, so the default design cannot use them. Take them off the ${byId.get(id).title} screen.`);
  }
  return made;
}
/** The saved default design, checked again; anything damaged counts as "no default", so it can never stop a bot from being created. */
export async function defaultDesign(db) {
  try { return cleanDefaultDesign((await readSettings(db, [DEFAULT_KEY]))[DEFAULT_KEY]); } catch { return { screens: {} }; }
}
// The Design page for the default: the same screens, shown for a made-up bot, without the per-bot layout settings.
function defaultView(design) {
  const { products_full_line: _width, products_layout: _layout, wide_messages: _wide, button_font: _font, button_fonts: _fonts, ...view } = designView({ name: 'My Shop', settings: {}, design });
  return view;
}
/** Admin → Bot Hosting → Default design. The addresses end like a bot's own (/ctl/design), so the website uses one Design page for both. */
export function defaultDesignRoutes(router, pool, audit, fetcher = fetch) {
  router.get('/default-design/ctl/design', async (req, res) => res.json(defaultView(await defaultDesign(pool))));
  router.post('/default-design/ctl/design', async (req, res) => {
    const next = cleanDefaultDesign(req.body);
    await writeSetting(pool, DEFAULT_KEY, next);
    await audit(pool, req, 'bot_default_design_save', 'setting', DEFAULT_KEY, { screens: Object.keys(next.screens) });
    res.json({ ok: true, ...defaultView(next) });
  });
  // The shared emoji list: every admin account sees it here, and only the main admin adds a pack or removes emojis, for every shop at once.
  router.get('/default-design/ctl/emojis', async (req, res) => res.json(await emojiView(pool, null)));
  // Owner's rule (2026-12-30): which premium emoji stands for a normal emoji in every bot is the main admin's choice, one by one.
  // `suggested` names the normal emojis the admin alerts use, so the admin sees what there is to choose for.
  // `batch` tells the website that several choices can be saved in one request (`changes`).
  const choices = async () => ({ choices: await emojiChoices(pool), suggested: emojisIn(`🧪${alertEmojis()}`), batch: true });
  router.get('/default-design/ctl/emojis/choices', async (req, res) => res.json(await choices()));
  router.post('/default-design/ctl/emojis/choices', async (req, res) => {
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can choose which premium emoji is shown');
    const one = z.object({ normal: z.string().trim().min(1).max(32), n: z.number().int().min(1).max(999999).nullable() }).strict();
    const body = z.union([one, z.object({ changes: z.array(one).min(1).max(500) }).strict()]).parse(req.body);
    const changes = 'changes' in body ? body.changes : [body];
    await setEmojiChoices(pool, changes);
    await audit(pool, req, 'shared_emoji_choice', 'setting', 'emoji_choices', changes.length === 1 ? changes[0] : { changes });
    res.json({ ok: true, ...(await choices()) });
  });
  // Owner's rule (2026-12-30): the main admin designs each alert's message; one design for the alerts of every bot.
  router.get('/default-design/ctl/alerts/design', async (req, res) => res.json(alertDesignView(await alertDesign(pool))));
  router.post('/default-design/ctl/alerts/design', async (req, res) => {
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can design the alerts');
    const { kind, design } = withAlertDesign(await alertDesign(pool), req.body);
    await writeSetting(pool, ALERT_DESIGN_KEY, design);
    await audit(pool, req, 'bot_alert_design_save', 'setting', ALERT_DESIGN_KEY, { kind, custom: Boolean(design[kind]) });
    res.json({ ok: true, ...alertDesignView(design) });
  });
  router.post('/default-design/ctl/emojis/pack', async (req, res) => {
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can load an emoji pack');
    const { link } = z.object({ link: z.string().trim().min(1, 'Paste the pack link').max(300) }).strict().parse(req.body);
    const done = await loadEmojiPack(pool, fetcher, link);
    await audit(pool, req, 'shared_emoji_pack', 'setting', 'shared_emojis', { pack: done.name, added: done.added });
    res.json({ ok: true, ...done });
  });
  // An emoji saved while Telegram was busy has no picture, and the website then shows the normal emoji instead. The main admin fetches
  // those pictures again here, a part of the list in each call (`after`/`next`), so no call runs long.
  router.get('/default-design/ctl/emojis/pictures', async (req, res) => res.json(await pictureCount(pool)));
  router.post('/default-design/ctl/emojis/pictures', async (req, res) => {
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can fetch emoji pictures');
    const { after } = z.object({ after: z.number().int().min(0).max(999999).default(0) }).strict().parse(req.body ?? {});
    res.json({ ok: true, ...(await fetchMissingPictures(pool, fetcher, after)) });
  });
  // Owner's rule (2026-12-28): the main admin makes the shared list larger or smaller. A smaller limit removes no emoji.
  // Since 2026-12-30 any whole number from 0 up is allowed; 0 lets no new emoji in.
  router.post('/default-design/ctl/emojis/limit', async (req, res) => {
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can change the emoji limit');
    const { max } = z.object({ max: z.number().int().min(EMOJI_LIMIT_LOW, `The limit cannot be below ${EMOJI_LIMIT_LOW}`).max(Number.MAX_SAFE_INTEGER, 'That number is too large') }).strict().parse(req.body);
    await setEmojiMax(pool, max);
    await audit(pool, req, 'shared_emoji_limit', 'setting', 'shared_emojis', { max });
    res.json({ ok: true, ...(await pictureCount(pool)) });
  });
  // Every emoji marked on the page goes in one save; one that is already gone is no error, as the result is what was asked for.
  router.post('/default-design/ctl/emojis/remove', async (req, res) => {
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can remove an emoji');
    const { numbers } = z.object({ numbers: z.array(z.number().int().min(1).max(999999)).min(1).max(100000) }).strict().parse(req.body);
    const removed = await removeEmojis(pool, numbers);
    await audit(pool, req, 'shared_emoji_remove', 'setting', 'shared_emojis', { numbers, removed });
    res.json({ ok: true, removed });
  });
  router.delete('/default-design/ctl/emojis/:n', async (req, res) => {
    if (req.admin.role !== 'admin') throw new ApiError(403, 'Only the main admin can remove an emoji');
    const n = Number(req.params.n);
    if (!Number.isInteger(n) || n < 1 || n > 999999 || !await removeEmojis(pool, [n])) throw new ApiError(404, 'This emoji is not in the list any more');
    await audit(pool, req, 'shared_emoji_remove', 'setting', 'shared_emojis', { n });
    res.json({ ok: true, ...(await emojiView(pool, null)) });
  });
}

/**
 * One screen as the bot shows it: the owner's own version when one is saved and still valid, else the standard one.
 * Saved data is checked again here, so a damaged row can never break a screen.
 */
export function screenLook(bot, id, forceStandard = false) {
  const s = byId.get(id);
  const saved = forceStandard ? null : bot?.design?.screens?.[id];
  if (saved) { try { return { id, ...checkScreen(s, saved), custom: true }; } catch { /* falls back to the standard screen */ } }
  return { id, ...standard(s), custom: false };
}

/**
 * The owner's text as Telegram takes it. Only <b>, <i>, <u>, <s> and <code> format text, and only when they are closed in order;
 * everything else is plain text, so nothing a bot owner types can make Telegram refuse the message.
 */
export function designHtml(raw) {
  const src = String(raw); const out = []; const open = [];
  const tag = /<(\/?)(b|i|u|s|code)>/g; let last = 0; let m;
  while ((m = tag.exec(src))) {
    out.push(escapeHtml(src.slice(last, m.index))); last = tag.lastIndex;
    const [all, closing, name] = m;
    if (!closing && open.at(-1) !== 'code' && !open.includes(name)) { open.push(name); out.push(all); }
    else if (closing && open.at(-1) === name) { open.pop(); out.push(all); }
    else out.push(escapeHtml(all));
  }
  out.push(escapeHtml(src.slice(last)));
  while (open.length) out.push(`</${open.pop()}>`);
  return out.join('');
}
/**
 * The screen's message with its {words} filled in. A {word} this screen does not know stays as typed. `book` holds the owner's
 * premium emojis ({e<n>} in the text); they are put in before the customer's own values, so a customer's name can never add one.
 */
export const screenText = (look, values, book = null) => emojiHtml(designHtml(look.text), book).replace(/\{(\w+)\}/g, (all, key) => (Object.hasOwn(values, key) ? escapeHtml(values[key]) : all));

// A {word} in a button's name (the price on Unlock Reseller) gets the screen's own value; button names are plain text.
const fillLabel = (label, values) => String(label).replace(/\{(\w+)\}/g, (all, key) => (Object.hasOwn(values, key) ? String(values[key]) : all));

/**
 * The screen's buttons for Telegram, in the owner's order, names and colours. What a button does comes from this file's list,
 * never from saved data. `special` gives a button another target ({ callback_data } or { url }); null leaves that button out.
 * `repeat` gives a repeated button its copies: { <button id>: [{ values, target }] }.
 */
export function screenKeyboard(look, special = {}, book = null, values = {}, repeat = {}) {
  const s = byId.get(look.id);
  const draw = (b, target, own) => ({ ...buttonLook(fillLabel(b.label, own), b.color === 'none' ? '' : b.color), ...emojiIcon(b.icon, book), ...target });
  return look.rows.flatMap(row => {
    const made = row.flatMap(b => {
      const known = s.buttons.find(x => x.id === b.id);
      // The owner's own link button only opens its link.
      if (!known) return b.url ? [draw(b, { url: b.url }, values)] : [];
      // A repeated button (a product's plans): one copy for each entry of `repeat`, with its own values and target. None given, no button.
      if (known.repeat) return (repeat[b.id] ?? []).map(copy => draw(b, copy.target, { ...values, ...copy.values }));
      const target = Object.hasOwn(special, b.id) ? special[b.id] : { callback_data: known.data };
      return target ? [draw(b, target, values)] : [];
    });
    // Copies fill lines of the width the owner gave the line: one each on a full line, two side by side on a half line.
    const lines = [];
    for (let i = 0; i < made.length; i += row.length) lines.push(made.slice(i, i + row.length));
    return lines;
  });
}

/**
 * Everything the Design page needs: each screen as saved, its standard version, and the limits. `base` is the admin's default
 * design: a screen's `reset_text`/`reset_rows` is what its reset button puts back, the admin's version of the screen when there
 * is one and the standard screen otherwise (owner's rule, 2026-12-20: a bot owner's reset returns to the admin's default).
 * `products` are the rows of the bot's own product buttons, shown on the Shop preview instead of the made-up ones.
 */
export function designView(bot, base = null, products = null) {
  const layout = productsLayout(bot);   // the owner's choice for the product buttons of the Shop
  const full = layout === 'full';
  return { max_label: MAX_LABEL, max_per_row: MAX_PER_ROW, colors: DESIGN_COLORS, products_full_line: full, products_layout: layout, wide_messages: bot.wide_messages === true,
    // The owner's one letter style for every button name of the bot, and the styles on offer.
    max_links: MAX_LINKS,
    button_font: BUTTON_FONT_IDS.includes(bot.button_font) ? bot.button_font : 'none', button_fonts: BUTTON_FONT_IDS,
    screens: SCREENS.map(s => {
      const look = screenLook(bot, s.id);
      const reset = screenLook({ design: base }, s.id);
      return { reset_text: reset.text, reset_rows: reset.rows, id: s.id, title: s.title, note: s.note, max_text: maxText(s), text: look.text, rows: look.rows, custom: look.custom, default_text: s.text, default_rows: standardRows(s),
        no_buttons: !s.buttons.length, must: s.must ?? [],
        fields: s.fields.map(key => ({ key, help: FIELDS[key][0], sample: FIELDS[key][1](bot) })), locked: s.buttons.filter(b => b.locked).map(b => b.id),
        opens: Object.fromEntries(s.buttons.filter(b => b.opens).map(b => [b.id, b.opens])),
        notes: Object.fromEntries(s.buttons.filter(b => b.note).map(b => [b.id, b.note])), needs: Object.fromEntries(s.buttons.filter(b => b.needs).map(b => [b.id, b.needs])),
        repeat: Object.fromEntries(s.buttons.filter(b => b.repeat).map(b => [b.id, b.repeat])), sample_rows: s.id === 'products' && bot.settings?.product_color ? s.sample.map(row => row.map(b => ({ ...b, color: bot.settings.product_color })))
          : s.id !== 'shop' ? s.sample ?? [] : products?.length ? products : full ? s.sample.flat().map(b => [b]) : s.sample };
    }) };
}

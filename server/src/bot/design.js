// The bot owner's own look for their bot. Each screen listed here has a standard text and standard buttons (the owner's demo bot);
// a bot owner may rewrite the text and rename, recolour, move or hide the buttons from Manage My Shop → Design.
// Owner's rules: design only. A button keeps doing what it always did, no button can be invented, and every screen that was never
// redesigned looks exactly as the standard one.
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { DIVIDER, escapeHtml } from './format.js';
import { BUTTON_COLORS, buttonLook } from './notify.js';
import { emojiHtml, emojiIcon } from './emojis.js';

/** 'none' is a button as Telegram draws it by itself. */
export const DESIGN_COLORS = ['none', ...BUTTON_COLORS];
export const MAX_LABEL = 40;
export const MAX_PER_ROW = 2;
const MAX_TEXT = 1500;

const head = (emoji, title) => `${emoji} <b>${title}</b>\n${DIVIDER}`;
// `data` is what the button sends when pressed (its action in screens.js); `opens` names the screen of this list it leads to.
const btn = (id, label, color, data, opens = '') => ({ id, label, color, data, opens });
const BACK = { ...btn('back', 'Back', 'red', 'menu', 'menu'), locked: true };
// My Keys is opened from My Profile, so its Back goes there.
const BACK_PROFILE = { ...btn('back', 'Back', 'red', 'profile', 'profile'), locked: true };

/** The words a text may carry in {braces}: what it means for the owner, and a made-up value for the preview. */
const FIELDS = {
  shop: ['your shop name', bot => shopName(bot)], SHOP: ['your shop name in capital letters', bot => shopName(bot).toUpperCase()],
  name: ["the customer's name", () => 'Rahul'], id: ["the customer's Telegram ID", () => '555000111'], balance: ["the customer's wallet balance", () => '₹250.00'],
  orders: ['how many orders the customer made', () => '4'], spent: ['all money the customer spent', () => '₹796.00'], deposited: ['all money the customer added', () => '₹1000.00'],
  ref_balance: ["the customer's referral balance", () => '₹12.00'], joined: ['the day the customer joined', () => '15 Dec 2026'], account: ['Standard or Reseller account', () => '👤 Standard account'],
  percent: ['your referral commission', () => '1'], referrals: ['how many people the customer invited', () => '3'], earned: ['what the customer earned from referrals', () => '₹24.00'],
  deposits: ['how many times the customer added money', () => '2'], month: ['the running month', () => 'December 2026'],
  price: ['your reseller upgrade price', () => '₹250.00'], bot: ["your bot's username", bot => bot?.bot_username || 'yourbot'],
  link: ["the customer's own invite link", bot => `https://t.me/${bot?.bot_username || 'yourbot'}?start=ref_555000111`],
};
const shopName = bot => String(bot?.settings?.store_display_name || bot?.name || 'My Shop');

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
    sample: [[{ label: 'PRODUCT ONE', color: 'blue' }, { label: 'PRODUCT TWO', color: 'blue' }]] },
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
    text: [head('🎁', 'REFERRAL PROGRAM'), '💰 Earn {percent}% commission on every purchase made by your referrals.', '', '📊 <b>Your Stats</b>', '👥 Referrals: {referrals}', '💵 Earned: {earned}',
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
  { id: 'keys', title: 'My Keys', note: "The customer's bought keys. The keys appear under your message by themselves.", fields: [],
    text: head('🔑', 'MY KEYS'), buttons: [btn('glory', 'Glory Status', 'blue', 'gst'), BACK_PROFILE], rows: [['glory'], ['back']] },
  { id: 'orders', title: 'All Orders', note: "The customer's history. Their last orders and deposits appear under your message by themselves.", fields: ['spent', 'orders', 'deposited', 'deposits'],
    text: [head('📜', 'ALL HISTORY'), '', '— 💎 Total spent: {spent} ({orders} orders)', '— 📥 Total deposited: {deposited} ({deposits} deposits)'].join('\n'), buttons: [BACK], rows: [['back']] },
  { id: 'top', title: 'Top Buyers', note: "This month's best buyers. The ranking appears under your message by itself.", fields: ['month'],
    text: [head('🏆', 'MONTHLY TOP BUYERS'), '📅 <b>{month} (IST)</b>'].join('\n'), buttons: [btn('refresh', 'Refresh', 'blue', 'top'), BACK], rows: [['refresh'], ['back']] },
  { id: 'svcs', title: 'Services', note: 'Shown while Services is still being set up.', fields: [],
    text: [head('🚀', 'SERVICES'), '', '🛠️ This part of the shop is being set up.', 'Please check back shortly.'].join('\n'), buttons: [BACK], rows: [['back']] },
  { id: 'reseller', title: 'Unlock Reseller', note: 'Shown while the reseller program is open with a price in Payment. A customer who is already a reseller sees only Back.', fields: ['price', 'bot', 'balance'],
    text: [head('💰', 'BECOME A RESELLER TODAY!'), '', '💰 <b>Upgrade Price: {price}</b>', '', '🚀 <b>Instant Reseller Upgrade!</b>', '├ 💰 Pay just {price} once', '├ ⚡ Instant reseller activation',
      '├ 💎 Unlock exclusive seller pricing', '├ 🌐 Best For Your Website And Bots', '├ 💰 Bulk Keys Available', '└ 🚀 Low Prices All', '', DIVIDER, '🚀 <b>No Manual Approval Required!</b>',
      '💰 Pay → ⚡ Instant Upgrade → 🚀 Start Selling', '', '🚀 <b>Bot username:</b> @{bot}', '', '👛 Wallet: {balance}'].join('\n'),
    buttons: [btn('unlock', 'Unlock Reseller ({price})', 'green', 'rslc'), btn('addbal', 'Add Balance', 'green', 'addbal', 'addbal'), BACK], rows: [['unlock'], ['addbal'], ['back']] },
];
const byId = new Map(SCREENS.map(s => [s.id, s]));
const maxText = s => s.max ?? MAX_TEXT;
const standardRows = s => s.rows.map(row => row.map(id => { const b = s.buttons.find(x => x.id === id); return { id, label: b.label, color: b.color }; }));
const standard = s => ({ text: s.text, rows: standardRows(s) });

const shape = z.object({ text: z.string().max(5000), rows: z.array(z.array(z.object({ id: z.string().max(20), label: z.string().max(200), color: z.enum(DESIGN_COLORS), icon: z.number().int().min(1).max(999999).optional() }).strict()).max(10)).max(30) }).strict();

/** Checks one screen as the bot owner made it and returns it ready to save. Throws a 400 that says what to fix. */
function checkScreen(s, input) {
  const parsed = shape.safeParse(input);
  if (!parsed.success) throw new ApiError(400, `The ${s.title} screen could not be read. Reload the page and try again.`);
  const text = parsed.data.text.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new ApiError(400, `Write the message for the ${s.title} screen`);
  if (text.length > maxText(s)) throw new ApiError(400, `The ${s.title} message can have at most ${maxText(s)} characters`);
  const seen = new Set();
  const rows = parsed.data.rows.filter(row => row.length).map(row => {
    if (row.length > MAX_PER_ROW) throw new ApiError(400, `A line can hold at most ${MAX_PER_ROW} buttons`);
    return row.map(b => {
      const known = s.buttons.find(x => x.id === b.id);
      if (!known) throw new ApiError(400, `The ${s.title} screen has no button "${b.id}". New buttons cannot be added.`);
      if (seen.has(b.id)) throw new ApiError(400, `"${known.label}" is on the ${s.title} screen twice`);
      seen.add(b.id);
      const label = b.label.trim();
      if (!label) throw new ApiError(400, 'Give every button a name');
      if (label.length > MAX_LABEL) throw new ApiError(400, `A button name can have at most ${MAX_LABEL} characters`);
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
 */
export function screenKeyboard(look, special = {}, book = null, values = {}) {
  const s = byId.get(look.id);
  return look.rows.map(row => row.map(b => {
    const target = Object.hasOwn(special, b.id) ? special[b.id] : { callback_data: s.buttons.find(x => x.id === b.id).data };
    return target ? { ...buttonLook(fillLabel(b.label, values), b.color === 'none' ? '' : b.color), ...emojiIcon(b.icon, book), ...target } : null;
  }).filter(Boolean)).filter(row => row.length);
}

/** Everything the Design page needs: each screen as saved, its standard version, and the limits. */
export function designView(bot) {
  const full = Boolean(bot.products_full_line);   // the owner's one width for every product button
  return { max_label: MAX_LABEL, max_per_row: MAX_PER_ROW, colors: DESIGN_COLORS, products_full_line: full,
    screens: SCREENS.map(s => {
      const look = screenLook(bot, s.id);
      return { id: s.id, title: s.title, note: s.note, max_text: maxText(s), text: look.text, rows: look.rows, custom: look.custom, default_text: s.text, default_rows: standardRows(s),
        fields: s.fields.map(key => ({ key, help: FIELDS[key][0], sample: FIELDS[key][1](bot) })), locked: s.buttons.filter(b => b.locked).map(b => b.id),
        opens: Object.fromEntries(s.buttons.filter(b => b.opens).map(b => [b.id, b.opens])), sample_rows: s.id === 'shop' && full ? s.sample.flat().map(b => [b]) : s.sample ?? [] };
    }) };
}

// The Telegram shop bot: every screen, button and text-input step.
import { db } from "./db";
import type { Database } from "./db-types";

import { DIVIDER, escapeHtml, header, istDate, istMonth, maskName, progressBar, rupees, smallCaps } from "./bot-format";
import { applyCoupon, isDigitsId, isValidUtr, parseAmount, parseOdds, pickPrize, priceFor, resellerProgress } from "./bot-logic";
import { tg, type Button, type ButtonColor, type Keyboard } from "./telegram";

type Tables = Database["public"]["Tables"];
type BotUser = Tables["bot_users"]["Row"];
type Settings = Tables["settings"]["Row"];

type TgUser = { id: number; first_name?: string; username?: string };
type TgMessage = {
  message_id: number;
  chat: { id: number; type: string };
  from?: TgUser;
  text?: string;
  reply_to_message?: { text?: string; caption?: string };
};
type TgUpdate = {
  update_id?: number;
  message?: TgMessage;
  callback_query?: { id: string; from: TgUser; data?: string; message?: TgMessage };
};

type Ctx = {
  chatId: number;
  user: BotUser;
  settings: Settings;
  /** The menu message to edit, when the update came from a button. */
  messageId?: number;
  botUsername?: string;
};

type Stats = { orders: number; spent: number; deposits: number; deposited: number; referrals: number; earned: number };

const btn = (style: ButtonColor) => (text: string, data: string): Button => ({ text, callback_data: data, style });
const green = btn("success");
const blue = btn("primary");
const red = btn("danger");
const BACK_MENU: Button[] = [red("Back", "menu")];

// List queries return [] rather than null when they succeed, so lists come back non-null.
type Checked<T> = NonNullable<T> extends unknown[] ? NonNullable<T> : T;

function check<T>(res: { data: T; error: { message: string } | null }): Checked<T> {
  if (res.error) throw new Error(res.error.message);
  return res.data as Checked<T>;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

function istDay(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }).format(
    new Date(iso),
  );
}

function randomCode(len: number): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return [...bytes].map((b) => alphabet[b % alphabet.length] ?? "X").join("");
}

/* ───────────── sending ───────────── */

async function send(ctx: Ctx, text: string, keyboard?: Keyboard): Promise<void> {
  await tg("sendMessage", {
    chat_id: ctx.chatId,
    text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
  });
}

/** Edits the current menu bubble; falls back to a new message when it cannot be edited. */
async function show(ctx: Ctx, text: string, keyboard: Keyboard): Promise<void> {
  if (ctx.messageId !== undefined) {
    try {
      await tg("editMessageText", {
        chat_id: ctx.chatId,
        message_id: ctx.messageId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: keyboard },
      });
      return;
    } catch {
      // e.g. the bubble is a video or too old: send a fresh one.
    }
  }
  await send(ctx, text, keyboard);
}

export async function notifyUser(telegramId: number, html: string): Promise<void> {
  await tg("sendMessage", { chat_id: telegramId, text: html, parse_mode: "HTML" });
}

async function notifyAdmin(settings: Settings, html: string): Promise<boolean> {
  if (!settings.admin_chat_id) return false;
  try {
    await tg("sendMessage", { chat_id: settings.admin_chat_id, text: html, parse_mode: "HTML" });
    return true;
  } catch (error) {
    console.error("Admin notification failed", error);
    return false;
  }
}

async function botUsername(ctx: Ctx): Promise<string> {
  if (!ctx.botUsername) {
    const me = await tg<{ username?: string }>("getMe", {});
    ctx.botUsername = me?.username ?? "";
  }
  return ctx.botUsername;
}

/* ───────────── data helpers ───────────── */

async function setState(ctx: Ctx, state: string | null, payload: Record<string, string | number> = {}): Promise<void> {
  check(await db.from("bot_users").update({ state, state_payload: payload }).eq("telegram_id", ctx.user.telegram_id));
  ctx.user.state = state;
  ctx.user.state_payload = payload;
}

async function loadStats(userId: number): Promise<Stats> {
  const s = obj(check(await db.rpc("user_stats", { p_user: userId })));
  const n = (k: string) => Number(s[k] ?? 0);
  return { orders: n("orders"), spent: n("spent"), deposits: n("deposits"), deposited: n("deposited"), referrals: n("referrals"), earned: n("earned") };
}

async function bestCoupon(userId: number): Promise<{ code: string; percent: number } | null> {
  const rows = check(
    await db.from("coupons").select("code, percent").eq("telegram_id", userId).eq("used", false).order("percent", { ascending: false }).limit(1),
  );
  return rows[0] ?? null;
}

type OrderLine = { created_at: string; amount: number; product: string; plan: string; key: string };

async function recentOrders(userId: number, limit: number): Promise<OrderLine[]> {
  const orders = check(
    await db.from("orders").select("created_at, amount, plan_id, key_id").eq("telegram_id", userId).order("created_at", { ascending: false }).limit(limit),
  );
  if (orders.length === 0) return [];
  const planIds = [...new Set(orders.map((o) => o.plan_id))];
  const keyIds = orders.map((o) => o.key_id).filter((k): k is string => k !== null);
  const plans = check(await db.from("plans").select("id, label, product_id").in("id", planIds));
  const products = check(await db.from("products").select("id, name").in("id", [...new Set(plans.map((p) => p.product_id))]));
  const keys = keyIds.length ? check(await db.from("keys").select("id, key_text").in("id", keyIds)) : [];
  return orders.map((o) => {
    const plan = plans.find((p) => p.id === o.plan_id);
    return {
      created_at: o.created_at,
      amount: Number(o.amount),
      plan: plan?.label ?? "Plan",
      product: products.find((p) => p.id === plan?.product_id)?.name ?? "Product",
      key: keys.find((k) => k.id === o.key_id)?.key_text ?? "",
    };
  });
}

/* ───────────── screens ───────────── */

async function mainMenu(ctx: Ctx, fresh = false): Promise<void> {
  const shop = escapeHtml(ctx.settings.shop_name.toUpperCase());
  const text = [
    `🏧 — <b>${shop}</b> — 🏧`,
    "",
    `👋 Hello, ${escapeHtml(ctx.user.first_name || "there")}!`,
    "",
    "🔑 Premium digital keys, instant delivery.",
    "",
    "— 🛍️ Wide product catalog",
    "— ⚡ Instant key delivery",
    "— 💳 100% secure payments",
    "— 🎁 Referrals & spin-to-win",
    "— 🛡️ 24/7 admin support",
    "",
    "Tap any button below to begin.",
  ].join("\n");
  const keyboard: Keyboard = [
    [green("Shop Now", "shop")],
    [green("My Profile", "profile"), green("Add Balance", "addbal")],
    [blue("All Orders", "orders"), blue("Referral", "ref")],
    [green("Lucky Spin", "spin"), green("How To Buy", "howto")],
    [red("Top Buyers", "top")],
    [green("Services", "svcs")],
    [green("Unlock Reseller", "reseller"), blue("Support", "support")],
  ];
  if (fresh) await send(ctx, text, keyboard);
  else await show(ctx, text, keyboard);
}

function shopHeader(ctx: Ctx): string {
  return `🏧 <b>${escapeHtml(ctx.settings.shop_name.toUpperCase())}</b>\n${DIVIDER}\n<i>Pick a product:</i>\n`;
}

async function categoriesScreen(ctx: Ctx): Promise<void> {
  const cats = check(await db.from("categories").select("id, name, emoji").order("sort").order("name"));
  const keyboard: Keyboard = cats.map((c) => [blue(`${c.emoji} ${smallCaps(c.name)}`.trim(), `cat:${c.id}`)]);
  keyboard.push(BACK_MENU);
  await show(ctx, `${shopHeader(ctx)}\n📁 <b>Choose a category</b>`, keyboard);
}

async function productsScreen(ctx: Ctx, categoryId: string): Promise<void> {
  const cat = check(await db.from("categories").select("name").eq("id", categoryId).maybeSingle());
  if (!cat) return categoriesScreen(ctx);
  const products = check(await db.from("products").select("id, name, emoji").eq("category_id", categoryId).eq("is_active", true).order("name"));
  const keyboard: Keyboard = [];
  for (let i = 0; i < products.length; i += 2) {
    keyboard.push(products.slice(i, i + 2).map((p) => blue(`${p.emoji ? `${p.emoji} ` : ""}${p.name.toUpperCase()}`, `prod:${p.id}`)));
  }
  keyboard.push([red("Back", "shop")]);
  const empty = products.length === 0 ? "\n\n<i>No products here yet.</i>" : "";
  await show(ctx, `${shopHeader(ctx)}\n📁 <b>${escapeHtml(smallCaps(cat.name))}</b>${empty}`, keyboard);
}

async function productScreen(ctx: Ctx, productId: string): Promise<void> {
  const product = check(await db.from("products").select("id, name, category_id").eq("id", productId).maybeSingle());
  if (!product) return categoriesScreen(ctx);
  const plans = check(await db.from("plans").select("id, label, price, reseller_price").eq("product_id", productId).order("sort").order("price"));
  const stock = check(await db.rpc("plan_stock", { p_product: productId }));
  const lines = [`🔑 <b>${escapeHtml(product.name.toUpperCase())}</b>`, DIVIDER, "", "📊 <b>STOCK & PRICING:</b>", DIVIDER, ""];
  const keyboard: Keyboard = [];
  for (const plan of plans) {
    const inStock = Number(stock.find((s) => s.plan_id === plan.id)?.stock ?? 0) > 0;
    const price = rupees(priceFor(plan, ctx.user.is_reseller));
    lines.push(`${inStock ? "✅" : "❌"} <b>${escapeHtml(plan.label)}</b>`, `— 📦 Stock: ${inStock ? "In Stock" : "Out of Stock"}`, `— 💰 Price: ${price}`, "");
    if (inStock) keyboard.push([green(`${plan.label} — ${price}`, `plan:${plan.id}`)]);
  }
  if (plans.length === 0) lines.push("<i>No plans yet.</i>", "");
  lines.push("🎯 <b>SELECT YOUR PLAN:</b>", DIVIDER);
  keyboard.push([red("Back", `cat:${product.category_id}`)]);
  await show(ctx, lines.join("\n"), keyboard);
}

async function insufficient(ctx: Ctx, need: number, back: string): Promise<void> {
  const text = [
    header("❌", "INSUFFICIENT BALANCE"),
    "",
    `— 💵 Need: ${rupees(need)}`,
    `— 💰 Have: ${rupees(ctx.user.balance)}`,
    "",
    "Add balance to your wallet and try again.",
  ].join("\n");
  await show(ctx, text, [[green("Add Balance", "addbal")], [red("Back", back)]]);
}

async function confirmPurchase(ctx: Ctx, planId: string): Promise<void> {
  const plan = check(await db.from("plans").select("id, label, price, reseller_price, product_id").eq("id", planId).maybeSingle());
  if (!plan) return categoriesScreen(ctx);
  const product = check(await db.from("products").select("name").eq("id", plan.product_id).maybeSingle());
  const back = `prod:${plan.product_id}`;
  const stock = check(await db.rpc("plan_stock", { p_product: plan.product_id }));
  if (Number(stock.find((s) => s.plan_id === plan.id)?.stock ?? 0) <= 0) {
    return show(ctx, `${header("❌", "OUT OF STOCK")}\n\nThis plan just sold out. Please pick another one.`, [[red("Back", back)]]);
  }
  const coupon = await bestCoupon(ctx.user.telegram_id);
  const base = priceFor(plan, ctx.user.is_reseller);
  const price = coupon ? applyCoupon(base, coupon.percent) : base;
  if (Number(ctx.user.balance) < price) return insufficient(ctx, price, back);
  const lines = [
    header("🛒", "CONFIRM PURCHASE"),
    "",
    `📦 ${escapeHtml(product?.name.toUpperCase() ?? "PRODUCT")} — ${escapeHtml(plan.label)}`,
    `💵 Price: ${rupees(price)}`,
  ];
  if (coupon) lines.push(`🎟️ Coupon: <code>${escapeHtml(coupon.code)}</code> (−${coupon.percent}%)`);
  lines.push(`💰 Balance: ${rupees(ctx.user.balance)}`, "", "Press <b>Confirm</b> to buy. The amount is taken from your wallet.");
  await show(ctx, lines.join("\n"), [[green("Confirm & Buy", `buy:${plan.id}`)], [red("Cancel", back)]]);
}

async function buy(ctx: Ctx, planId: string): Promise<void> {
  const plan = check(await db.from("plans").select("label, product_id").eq("id", planId).maybeSingle());
  const res = obj(check(await db.rpc("buy_plan", { p_user: ctx.user.telegram_id, p_plan: planId })));
  const back = plan ? `prod:${plan.product_id}` : "shop";
  if (res["ok"] !== true) {
    if (res["error"] === "balance") return insufficient(ctx, Number(res["price"] ?? 0), back);
    if (res["error"] === "stock") {
      return show(ctx, `${header("❌", "OUT OF STOCK")}\n\nThis plan just sold out. Please pick another one.`, [[red("Back", back)]]);
    }
    return show(ctx, `${header("❌", "PURCHASE FAILED")}\n\nThis plan is no longer available.`, [[red("Back", "shop")]]);
  }
  const product = plan ? check(await db.from("products").select("name").eq("id", plan.product_id).maybeSingle()) : null;
  const lines = [
    header("✅", "PURCHASE SUCCESSFUL"),
    "",
    `📦 ${escapeHtml(product?.name.toUpperCase() ?? "PRODUCT")} — ${escapeHtml(plan?.label ?? "")}`,
    `💵 Paid: ${rupees(Number(res["price"] ?? 0))}`,
    `💼 New balance: ${rupees(Number(res["balance"] ?? 0))}`,
    "",
    "🔑 <b>Your key</b> (tap to copy):",
    `<code>${escapeHtml(String(res["key"] ?? ""))}</code>`,
  ];
  await show(ctx, lines.join("\n"), [[green("My Keys", "keys")], BACK_MENU]);
}

async function profileScreen(ctx: Ctx): Promise<void> {
  const s = await loadStats(ctx.user.telegram_id);
  const u = ctx.user;
  const text = [
    header("👤", "MY PROFILE"),
    `— 🆔 ID: <code>${u.telegram_id}</code>`,
    `— 📛 Name: ${escapeHtml(u.first_name)}`,
    `— 🌐 Country: ${escapeHtml(u.country)}`,
    `— 💼 Balance: ${rupees(u.balance)}`,
    `— 🎁 Ref Balance: ${rupees(u.ref_balance)}`,
    `— 📦 Orders: ${s.orders}`,
    `— 💎 Lifetime spent: ${rupees(s.spent)}`,
    `— 📥 Total deposited: ${rupees(s.deposited)}`,
    `— 📅 Joined: ${istDay(u.joined_at)} IST`,
    "",
    u.is_reseller ? "💎 Reseller account" : "👤 Standard account",
  ].join("\n");
  await show(ctx, text, [[green("Add Balance", "addbal"), green("My Keys", "keys")], BACK_MENU]);
}

async function keysScreen(ctx: Ctx): Promise<void> {
  const orders = await recentOrders(ctx.user.telegram_id, 10);
  const lines = [header("🔑", "MY KEYS"), ""];
  if (orders.length === 0) lines.push("No keys yet. Buy your first product from the shop.");
  for (const o of orders) {
    lines.push(`— 📦 ${escapeHtml(o.product.toUpperCase())} — ${escapeHtml(o.plan)} · ${istDay(o.created_at)}`, `<code>${escapeHtml(o.key)}</code>`, "");
  }
  await show(ctx, lines.join("\n").trimEnd(), [[red("Back", "profile")]]);
}

async function addBalanceScreen(ctx: Ctx): Promise<void> {
  const text = [header("💳", "ADD BALANCE"), "", "🇮🇳 UPI India Payment", "✅ Select an INR amount below:"].join("\n");
  const amounts = [10, 20, 50, 100, 200, 500];
  const keyboard: Keyboard = [];
  for (let i = 0; i < amounts.length; i += 2) keyboard.push(amounts.slice(i, i + 2).map((a) => green(`₹${a}`, `amt:${a}`)));
  keyboard.push([green("Custom Amount (INR)", "amtc")], BACK_MENU);
  await show(ctx, text, keyboard);
}

async function payScreen(ctx: Ctx, amount: number, fresh: boolean): Promise<void> {
  await setState(ctx, "utr", { amount });
  const text = [
    header("💳", "ADD BALANCE"),
    "",
    `— 💵 Amount: <b>${rupees(amount)}</b>`,
    `— 🏦 UPI ID: <code>${escapeHtml(ctx.settings.upi_id)}</code> (tap to copy)`,
    "",
    "1️⃣ Pay the exact amount to the UPI ID above.",
    "2️⃣ Send the <b>UTR / transaction ID</b> here after paying.",
    "",
    "⏳ Your balance is added once the admin approves the payment.",
  ].join("\n");
  const keyboard: Keyboard = [[red("Cancel", "addbal")]];
  if (ctx.settings.upi_qr_url) {
    try {
      await tg("sendPhoto", { chat_id: ctx.chatId, photo: ctx.settings.upi_qr_url, caption: text, parse_mode: "HTML", reply_markup: { inline_keyboard: keyboard } });
      return;
    } catch {
      // QR image could not be sent: show the text version.
    }
  }
  if (fresh) await send(ctx, text, keyboard);
  else await show(ctx, text, keyboard);
}

async function submitUtr(ctx: Ctx, text: string): Promise<void> {
  const amount = Number(obj(ctx.user.state_payload)["amount"] ?? 0);
  if (!isValidUtr(text) || !(amount > 0)) {
    return send(ctx, "❌ That doesn't look like a UTR. Send the 6–30 letter/number transaction ID from your payment app.", [[red("Cancel", "addbal")]]);
  }
  const utr = text.trim().toUpperCase();
  const { error } = await db.from("deposits").insert({ telegram_id: ctx.user.telegram_id, amount, utr });
  if (error) {
    if (error.code === "23505") return send(ctx, "❌ This UTR was already submitted. Send a different one.", [[red("Cancel", "addbal")]]);
    throw new Error(error.message);
  }
  await setState(ctx, null);
  await send(
    ctx,
    [header("✅", "DEPOSIT SUBMITTED"), "", `— 💵 Amount: ${rupees(amount)}`, `— 🧾 UTR: <code>${utr}</code>`, "", "⏳ Waiting for admin approval. You'll get a message here once it's added to your wallet."].join("\n"),
    [BACK_MENU],
  );
  await notifyAdmin(
    ctx.settings,
    [header("💳", "NEW DEPOSIT REQUEST"), `— 👤 ${escapeHtml(ctx.user.first_name)} (<code>${ctx.user.telegram_id}</code>)`, `— 💵 ${rupees(amount)}`, `— 🧾 UTR: <code>${utr}</code>`, "", "Approve or reject it in the dashboard."].join("\n"),
  );
}

async function historyScreen(ctx: Ctx): Promise<void> {
  const id = ctx.user.telegram_id;
  const s = await loadStats(id);
  const orders = await recentOrders(id, 10);
  const deposits = check(await db.from("deposits").select("created_at, amount, status").eq("telegram_id", id).order("created_at", { ascending: false }).limit(10));
  const rows = [
    ...orders.map((o) => ({ at: o.created_at, line: `— 🛒 ${istDay(o.created_at)} · ${escapeHtml(o.product.toUpperCase())} ${escapeHtml(o.plan)} · −${rupees(o.amount)}` })),
    ...deposits.map((d) => ({ at: d.created_at, line: `— 📥 ${istDay(d.created_at)} · Deposit ${rupees(d.amount)} · ${escapeHtml(d.status)}` })),
  ]
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, 10);
  const text = [
    header("📜", "ALL HISTORY"),
    "",
    `— 💎 Total spent: ${rupees(s.spent)} (${s.orders} orders)`,
    `— 📥 Total deposited: ${rupees(s.deposited)} (${s.deposits} deposits)`,
    "",
    rows.length ? rows.map((r) => r.line).join("\n") : "No orders or deposits yet.",
  ].join("\n");
  await show(ctx, text, [BACK_MENU]);
}

async function referralScreen(ctx: Ctx): Promise<void> {
  const s = await loadStats(ctx.user.telegram_id);
  const link = `https://t.me/${await botUsername(ctx)}?start=ref_${ctx.user.telegram_id}`;
  const pct = Number(ctx.settings.referral_pct);
  const text = [
    header("🎁", "REFERRAL PROGRAM"),
    `💰 Earn ${pct}% commission on every purchase made by your referrals.`,
    "",
    "📊 <b>Your Stats</b>",
    `👥 Referrals: ${s.referrals}`,
    `💵 Earned: ${rupees(s.earned)}`,
    `💼 Ref balance: ${rupees(ctx.user.ref_balance)}`,
    "",
    "🔗 <b>Your link</b>",
    `<code>${link}</code> (tap to copy)`,
    "",
    "📤 Share & earn!",
  ].join("\n");
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(`Get digital keys instantly at ${ctx.settings.shop_name}`)}`;
  await show(ctx, text, [[{ text: "Share Now ↗", url: share, style: "success" }], BACK_MENU]);
}

async function spinScreen(ctx: Ctx): Promise<void> {
  const text = [
    header("🎰", "LUCKY SPIN"),
    "🎡 Spin the wheel for rewards!",
    "🎁 <b>Possible prizes:</b>",
    "— 💰 Free balance",
    "— 🎟️ Discount coupon",
    "— 😅 Better luck tomorrow",
    "",
    "— ⏰ 1 FREE spin per day",
    `— 💼 Your balance: ${rupees(ctx.user.balance)}`,
    "",
    "🍀 Try your luck — it's free!",
  ].join("\n");
  await show(ctx, text, [[green("Spin Now", "spinnow")], BACK_MENU]);
}

async function doSpin(ctx: Ctx): Promise<void> {
  const id = ctx.user.telegram_id;
  const day = istDate();
  const result = (body: string) => show(ctx, [header("🎰", "LUCKY SPIN"), "", body, "", "🌅 Come back tomorrow for another free spin!"].join("\n"), [BACK_MENU]);
  const used = check(await db.from("spins").select("spin_date").eq("telegram_id", id).eq("spin_date", day).maybeSingle());
  if (used) return result("⏳ <b>You already used today's free spin.</b>");
  await show(ctx, "🎰 Spinning....", []);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const prize = pickPrize(parseOdds(ctx.settings.spin_odds), Math.random(), Math.random());
  const res = obj(check(await db.rpc("do_spin", { p_user: id, p_day: day, p_type: prize.type, p_value: prize.value })));
  if (res["ok"] !== true) return result("⏳ <b>You already used today's free spin.</b>");
  if (prize.type === "balance") return result(`🎉 <b>You won ${rupees(prize.value)}!</b>\n💼 It was added to your wallet.`);
  if (prize.type === "coupon") {
    const code = `SPIN-${randomCode(6)}`;
    check(await db.from("coupons").insert({ code, percent: prize.value, telegram_id: id }));
    return result(`🎟️ <b>You won a ${prize.value}% coupon: <code>${code}</code></b>\nIt is applied automatically to your next purchase.`);
  }
  return result("😢 <b>Better luck tomorrow!</b>");
}

async function howToScreen(ctx: Ctx): Promise<void> {
  const intro = [header("📖", "HOW TO USE — VIDEO GUIDE"), "", "Follow the video guide to learn how to purchase and use products."].join("\n");
  if (ctx.settings.video_file_id) {
    try {
      await tg("sendVideo", { chat_id: ctx.chatId, video: ctx.settings.video_file_id, caption: intro, parse_mode: "HTML", reply_markup: { inline_keyboard: [BACK_MENU] } });
      return;
    } catch (error) {
      console.error("How-to video could not be sent", error);
    }
  }
  await show(ctx, `${intro}\n\n⏳ Video guide is not configured yet.`, [BACK_MENU]);
}

async function topBuyersScreen(ctx: Ctx): Promise<void> {
  const month = istMonth();
  const data = obj(check(await db.rpc("top_buyers", { p_from: month.startIso, p_user: ctx.user.telegram_id })));
  const top = Array.isArray(data["top"]) ? (data["top"] as unknown[]).map(obj) : [];
  const medals = ["🥇", "🥈", "🥉"];
  const rows = top.map((row, i) => `${medals[i] ?? `${i + 1}.`} ${escapeHtml(maskName(String(row["name"] ?? "User")))} — ${rupees(Number(row["spent"] ?? 0))}`);
  const me = data["me"] ? obj(data["me"]) : null;
  const text = [
    header("🏆", "MONTHLY TOP BUYERS"),
    `📅 <b>${month.label} (IST)</b>`,
    `🎁 #1 Buyer wins ${rupees(ctx.settings.top_buyer_prize)} after month end`,
    "🔄 Rankings reset on the 1st",
    "",
    rows.length ? rows.join("\n") : "No completed purchases this month yet.",
    DIVIDER,
    "👤 <b>Your Ranking</b>",
    `${escapeHtml(ctx.user.first_name)} | 💎 ${ctx.user.is_reseller ? "Reseller" : "User"}`,
    me ? `#${Number(me["rank"])} — ${rupees(Number(me["spent"] ?? 0))}` : "Unranked — make your first purchase!",
  ].join("\n");
  await show(ctx, text, [[blue("Refresh", "top")], BACK_MENU]);
}

async function servicesScreen(ctx: Ctx): Promise<void> {
  const services = check(await db.from("services").select("id, name").order("sort").order("name"));
  const text = [
    header("🚀", "SERVICES"),
    `💰 Balance: ${rupees(ctx.user.balance)}`,
    "",
    "Pick a service, send your ID and we process it. Use <b>My Requests</b> to follow the status and press <b>Refresh</b>.",
  ].join("\n");
  const keyboard: Keyboard = services.map((s) => [blue(s.name, `svc:${s.id}`)]);
  keyboard.push([green("My Requests", "reqs")], BACK_MENU);
  await show(ctx, text, keyboard);
}

async function serviceScreen(ctx: Ctx, serviceId: string): Promise<void> {
  const service = check(await db.from("services").select("name").eq("id", serviceId).maybeSingle());
  if (!service) return servicesScreen(ctx);
  const plans = check(await db.from("service_plans").select("id, label, price").eq("service_id", serviceId).order("price"));
  const text = [header("🚀", escapeHtml(service.name.toUpperCase())), `💰 Balance: ${rupees(ctx.user.balance)}`, "", plans.length ? "Choose a plan:" : "<i>No plans yet.</i>"].join("\n");
  const keyboard: Keyboard = plans.map((p) => [green(`${p.label} — ${rupees(p.price)}`, `splan:${p.id}`)]);
  keyboard.push([red("Back", "svcs")]);
  await show(ctx, text, keyboard);
}

async function servicePlanPrompt(ctx: Ctx, planId: string): Promise<void> {
  const plan = check(await db.from("service_plans").select("id, label, price, service_id").eq("id", planId).maybeSingle());
  if (!plan) return servicesScreen(ctx);
  if (Number(ctx.user.balance) < Number(plan.price)) return insufficient(ctx, Number(plan.price), `svc:${plan.service_id}`);
  await setState(ctx, "service_id", { plan: plan.id });
  const text = [`💵 Price: ${rupees(plan.price)}`, `💰 Balance: ${rupees(ctx.user.balance)}`, "", "🏰 <b>Send your ID</b> (numbers only):"].join("\n");
  await send(ctx, text, [[red("Cancel", "svcs")]]);
}

async function serviceIdEntered(ctx: Ctx, text: string): Promise<void> {
  const planId = String(obj(ctx.user.state_payload)["plan"] ?? "");
  if (!isDigitsId(text)) return send(ctx, "❌ Numbers only, try again.", [[red("Cancel", "svcs")]]);
  const plan = check(await db.from("service_plans").select("id, label, price, service_id").eq("id", planId).maybeSingle());
  if (!plan) {
    await setState(ctx, null);
    return servicesScreen(ctx);
  }
  const service = check(await db.from("services").select("name").eq("id", plan.service_id).maybeSingle());
  const input = text.trim();
  await setState(ctx, "service_confirm", { plan: plan.id, input });
  const body = [
    header("🚀", "CONFIRM"),
    "",
    `📦 ${escapeHtml(service?.name ?? "Service")} — ${escapeHtml(plan.label)}`,
    `🆔 ID: <code>${input}</code>`,
    `💵 Price: ${rupees(plan.price)}`,
    `💰 Balance: ${rupees(ctx.user.balance)}`,
  ].join("\n");
  await send(ctx, body, [[green("Confirm", "sok")], [red("Cancel", "svcs")]]);
}

async function serviceConfirm(ctx: Ctx, prev: { state: string | null; payload: Record<string, unknown> }): Promise<void> {
  const planId = String(prev.payload["plan"] ?? "");
  const input = String(prev.payload["input"] ?? "");
  if (prev.state !== "service_confirm" || !planId || !isDigitsId(input)) return servicesScreen(ctx);
  const res = obj(check(await db.rpc("buy_service", { p_user: ctx.user.telegram_id, p_plan: planId, p_input: input })));
  if (res["ok"] !== true) {
    if (res["error"] === "balance") {
      const plan = check(await db.from("service_plans").select("price").eq("id", planId).maybeSingle());
      return insufficient(ctx, Number(plan?.price ?? 0), "svcs");
    }
    return servicesScreen(ctx);
  }
  const text = [header("✅", "REQUEST CREATED"), "", `🆔 ID: <code>${input}</code>`, "📌 Status: ⏳ pending", "", "Open <b>My Requests</b> to follow the status."].join("\n");
  await show(ctx, text, [[green("My Requests", "reqs")], [red("Back", "svcs")]]);
  await notifyAdmin(
    ctx.settings,
    [header("🚀", "NEW SERVICE REQUEST"), `— 👤 ${escapeHtml(ctx.user.first_name)} (<code>${ctx.user.telegram_id}</code>)`, `— 🆔 ID: <code>${input}</code>`, "", "Process it in the dashboard."].join("\n"),
  );
}

async function requestsScreen(ctx: Ctx): Promise<void> {
  const reqs = check(
    await db.from("service_requests").select("plan_id, input_id, amount, status, created_at").eq("telegram_id", ctx.user.telegram_id).order("created_at", { ascending: false }).limit(10),
  );
  const planIds = [...new Set(reqs.map((r) => r.plan_id))];
  const plans = planIds.length ? check(await db.from("service_plans").select("id, label, service_id").in("id", planIds)) : [];
  const services = plans.length ? check(await db.from("services").select("id, name").in("id", [...new Set(plans.map((p) => p.service_id))])) : [];
  const icons: Record<string, string> = { pending: "⏳", processing: "⚙️", done: "✅", failed: "❌" };
  const lines = [header("📋", "MY REQUESTS"), ""];
  if (reqs.length === 0) lines.push("No requests yet.");
  for (const r of reqs) {
    const plan = plans.find((p) => p.id === r.plan_id);
    const name = services.find((s) => s.id === plan?.service_id)?.name ?? "Service";
    lines.push(
      `${icons[r.status] ?? "•"} <b>${escapeHtml(name)}</b> — ${escapeHtml(r.status)}`,
      `— 🆔 <code>${escapeHtml(r.input_id)}</code> · ${rupees(r.amount)} · ${istDay(r.created_at)}`,
      "",
    );
  }
  await show(ctx, lines.join("\n").trimEnd(), [[blue("Refresh", "reqs")], [red("Back", "svcs")]]);
}

async function resellerScreen(ctx: Ctx): Promise<void> {
  const s = await loadStats(ctx.user.telegram_id);
  const min = Number(ctx.settings.reseller_min_deposit);
  const progress = ctx.user.is_reseller ? { pct: 100, remaining: 0 } : resellerProgress(s.deposited, min);
  const text = [
    header("💰", "BECOME A RESELLER TODAY!"),
    "",
    `💰 <b>Minimum Deposit: ${rupees(min)}</b>`,
    "",
    "🚀 <b>Automatic Reseller Upgrade!</b>",
    `├ 💰 Deposit just ${rupees(min)}`,
    "├ ⚡ Automatic reseller activation",
    "├ 💎 Unlock exclusive seller pricing",
    "├ 🌐 Best For Your Website And Bots",
    "├ 💰 Bulk Keys Available",
    "└ 🚀 Low Prices All",
    "",
    DIVIDER,
    "🚀 <b>No Manual Approval Required!</b>",
    "💰 Deposit → ⚡ Auto Upgrade → 🚀 Start Selling",
    "",
    `🚀 <b>Bot username:</b> @${await botUsername(ctx)}`,
    "",
    "📊 <b>Your progress</b>",
    `— ${progressBar(progress.pct)} ${progress.pct}%`,
    `— 💰 Deposited so far: ${rupees(s.deposited)}`,
    `— 🎯 Remaining to qualify: ${rupees(progress.remaining)}`,
    "",
    ctx.user.is_reseller ? "✅ You are a reseller. Reseller prices are active." : "Deposits stay in your wallet; no upgrade charge.",
  ].join("\n");
  await show(ctx, text, [[green("Add Deposit", "addbal")], BACK_MENU]);
}

async function supportScreen(ctx: Ctx): Promise<void> {
  const text = [
    `🛟 <b>${escapeHtml(ctx.settings.shop_name.toUpperCase())} — Support</b>`,
    "",
    "🎧 Our team is here to help you.",
    "",
    "<b>We can assist with:</b>",
    "— 🔑 Orders & key delivery",
    "— 💰 Payments & balance",
    "— ❓ Product questions",
    "— ⚙️ Any other issue",
    "",
    "⏱️ Typical reply time: within a few hours.",
    "",
    "👇 Tap a button below to contact us directly.",
    "",
    "🎫 Open a support ticket to message our team inside this bot.",
  ].join("\n");
  const admin = ctx.settings.admin_username.replace(/^@/, "");
  await show(ctx, text, [[{ text: "Chat With Admin ↗", url: `https://t.me/${admin}`, style: "success" }], [blue("Open Ticket", "tkt")], BACK_MENU]);
}

async function openTicket(ctx: Ctx): Promise<void> {
  const id = `TKT-${randomCode(6)}`;
  check(await db.from("tickets").insert({ id, telegram_id: ctx.user.telegram_id }));
  await setState(ctx, "ticket_message", { ticket: id });
  const text = [
    "🎫 <b>TICKET CREATED</b> 🎫",
    DIVIDER,
    "",
    `🆔 Ticket ID: <code>${id}</code>`,
    "",
    "✍️ Type your message or problem now.",
    "",
    "Our admin will receive it instantly and reply to you right here.",
  ].join("\n");
  await send(ctx, text, [BACK_MENU]);
}

async function ticketMessage(ctx: Ctx, ticketId: string, text: string): Promise<void> {
  check(await db.from("ticket_messages").insert({ ticket_id: ticketId, text }));
  check(await db.from("tickets").update({ status: "open" }).eq("id", ticketId));
  const delivered = await notifyAdmin(
    ctx.settings,
    [`🎫 <b>${ticketId}</b>`, `👤 ${escapeHtml(ctx.user.first_name)} (<code>${ctx.user.telegram_id}</code>)`, "", escapeHtml(text), "", "<i>Reply to this message to answer.</i>"].join("\n"),
  );
  await send(ctx, delivered ? "✅ Message sent to admin." : "⚠️ Ticket saved, but admin delivery failed. Please contact support or try again.");
}

/** An admin answering a forwarded ticket by replying to it in Telegram. */
async function adminReply(msg: TgMessage, settings: Settings): Promise<boolean> {
  if (!settings.admin_chat_id || msg.chat.id !== Number(settings.admin_chat_id) || !msg.text) return false;
  const quoted = msg.reply_to_message?.text ?? msg.reply_to_message?.caption ?? "";
  const ticketId = /TKT-[A-Z0-9]{6}/.exec(quoted)?.[0];
  if (!ticketId) return false;
  const ticket = check(await db.from("tickets").select("id, telegram_id").eq("id", ticketId).maybeSingle());
  if (!ticket) return false;
  await sendTicketReply(ticket.id, ticket.telegram_id, msg.text);
  await tg("sendMessage", { chat_id: msg.chat.id, text: `✅ Reply sent (${ticket.id}).` });
  return true;
}

export async function sendTicketReply(ticketId: string, telegramId: number, text: string): Promise<void> {
  check(await db.from("ticket_messages").insert({ ticket_id: ticketId, text, from_admin: true }));
  await notifyUser(telegramId, [`💬 <b>Admin reply</b> · <code>${ticketId}</code>`, DIVIDER, "", escapeHtml(text), "", "<i>Type a message here to answer.</i>"].join("\n"));
}

/* ───────────── routing ───────────── */

async function loadSettings(): Promise<Settings> {
  const settings = check(await db.from("settings").select("*").eq("id", 1).maybeSingle());
  if (!settings) throw new Error("Shop settings row is missing");
  return settings;
}

async function loadUser(from: TgUser, referrer: number | null): Promise<BotUser> {
  const existing = check(await db.from("bot_users").select("*").eq("telegram_id", from.id).maybeSingle());
  const firstName = from.first_name ?? "";
  const username = from.username ?? null;
  if (existing) {
    if (existing.first_name !== firstName || existing.username !== username) {
      check(await db.from("bot_users").update({ first_name: firstName, username }).eq("telegram_id", from.id));
    }
    return { ...existing, first_name: firstName, username };
  }
  // The referrer is saved on the first start only, and must be another existing user.
  let referredBy: number | null = null;
  if (referrer !== null && referrer !== from.id) {
    const ref = check(await db.from("bot_users").select("telegram_id").eq("telegram_id", referrer).maybeSingle());
    if (ref) referredBy = ref.telegram_id;
  }
  const { data, error } = await db.from("bot_users").insert({ telegram_id: from.id, first_name: firstName, username, referred_by: referredBy }).select("*").single();
  if (error) {
    // Two updates raced to create the same user.
    const again = check(await db.from("bot_users").select("*").eq("telegram_id", from.id).maybeSingle());
    if (again) return again;
    throw new Error(error.message);
  }
  return data;
}

async function onMessage(msg: TgMessage): Promise<void> {
  const settings = await loadSettings();
  if (await adminReply(msg, settings)) return;
  if (msg.chat.type !== "private" || !msg.from) return;
  const text = (msg.text ?? "").trim();
  const start = /^\/start(?:@\w+)?(?:\s+(\S+))?$/.exec(text);
  const refMatch = start?.[1] ? /^ref_(\d{1,15})$/.exec(start[1]) : null;
  const user = await loadUser(msg.from, refMatch?.[1] ? Number(refMatch[1]) : null);
  const ctx: Ctx = { chatId: msg.chat.id, user, settings };
  if (user.is_banned) return send(ctx, "🚫 Your account is blocked. Please contact support.");

  if (start || text === "/menu") {
    if (user.state) await setState(ctx, null);
    return mainMenu(ctx, true);
  }
  if (!text) return send(ctx, "Please send text only.", [BACK_MENU]);

  const payload = obj(user.state_payload);
  switch (user.state) {
    case "custom_amount": {
      const amount = parseAmount(text);
      if (amount === null) return send(ctx, "❌ Send a valid amount in INR, for example <code>150</code>.", [[red("Cancel", "addbal")]]);
      return payScreen(ctx, amount, true);
    }
    case "utr":
      return submitUtr(ctx, text);
    case "service_id":
      return serviceIdEntered(ctx, text);
    case "service_confirm":
      return send(ctx, "Press <b>Confirm</b> above, or cancel.", [[red("Cancel", "svcs")]]);
    case "ticket_message":
      return ticketMessage(ctx, String(payload["ticket"] ?? ""), text);
    default: {
      // No step in progress: continue the latest open ticket, otherwise show the menu.
      const open = check(await db.from("tickets").select("id").eq("telegram_id", user.telegram_id).eq("status", "open").order("created_at", { ascending: false }).limit(1));
      if (open[0]) return ticketMessage(ctx, open[0].id, text);
      return mainMenu(ctx, true);
    }
  }
}

async function onCallback(cb: NonNullable<TgUpdate["callback_query"]>): Promise<void> {
  tg("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => undefined);
  const msg = cb.message;
  if (!msg || msg.chat.type !== "private") return;
  const settings = await loadSettings();
  const user = await loadUser(cb.from, null);
  const ctx: Ctx = { chatId: msg.chat.id, user, settings, messageId: msg.message_id };
  if (user.is_banned) return send(ctx, "🚫 Your account is blocked. Please contact support.");

  // Any button press leaves the text-input step that was in progress.
  const prev = { state: user.state, payload: obj(user.state_payload) };
  if (user.state) await setState(ctx, null);

  const [action = "", arg = ""] = (cb.data ?? "").split(":");
  switch (action) {
    case "shop":
      return categoriesScreen(ctx);
    case "cat":
      return productsScreen(ctx, arg);
    case "prod":
      return productScreen(ctx, arg);
    case "plan":
      return confirmPurchase(ctx, arg);
    case "buy":
      return buy(ctx, arg);
    case "profile":
      return profileScreen(ctx);
    case "keys":
      return keysScreen(ctx);
    case "addbal":
      return addBalanceScreen(ctx);
    case "amt": {
      const amount = parseAmount(arg);
      return amount === null ? addBalanceScreen(ctx) : payScreen(ctx, amount, false);
    }
    case "amtc":
      await setState(ctx, "custom_amount");
      return send(ctx, "✍️ Send the amount in INR (numbers only, minimum ₹1):", [[red("Cancel", "addbal")]]);
    case "orders":
      return historyScreen(ctx);
    case "ref":
      return referralScreen(ctx);
    case "spin":
      return spinScreen(ctx);
    case "spinnow":
      return doSpin(ctx);
    case "howto":
      return howToScreen(ctx);
    case "top":
      return topBuyersScreen(ctx);
    case "svcs":
      return servicesScreen(ctx);
    case "svc":
      return serviceScreen(ctx, arg);
    case "splan":
      return servicePlanPrompt(ctx, arg);
    case "sok":
      return serviceConfirm(ctx, prev);
    case "reqs":
      return requestsScreen(ctx);
    case "reseller":
      return resellerScreen(ctx);
    case "support":
      return supportScreen(ctx);
    case "tkt":
      return openTicket(ctx);
    default:
      return mainMenu(ctx);
  }
}

/** Handles one Telegram update. Duplicate deliveries are dropped by update_id. */
export async function handleUpdate(update: TgUpdate): Promise<void> {
  if (typeof update.update_id !== "number") return;
  const { error } = await db.from("telegram_updates").insert({ update_id: update.update_id });
  if (error) {
    if (error.code === "23505") return;
    throw new Error(error.message);
  }
  if (update.callback_query) await onCallback(update.callback_query);
  else if (update.message) await onMessage(update.message);
}

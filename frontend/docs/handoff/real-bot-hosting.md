# Real Admin Shops: Bot Hosting screens (viewed read-only, 2026-12-14)

No customer data is recorded here. Nothing was changed on the real site.

## Bot Hosting page (seller)
- Intro: "Get your own shop bot, running on our server. Send your bot token, admin ID and shop name — your bot starts instantly. Products and durations are added automatically; open your bot and send /admin to set your prices. The hosting fee and the keys your bot sells are paid from your wallet balance."
- Bot card: shop name, `@username · admin ID <id>`, green RUNNING badge, "24d 8h left", "Valid till dd/mm/yy hh:mm", wide button "🛠 MANAGE MY SHOP", then five small icon buttons in a row: Renew (green), Restart, Token, Logs, Delete (red).
- Logs: modal "📄 Bot log" with monospace log lines and a CLOSE button.
- "Host a new bot" card: Bot token (from @BotFather), Bot admin Telegram ID (numeric), Shop name, Plan select ("1 Day — $0.40" style), "🚀 PAY & START BOT".
- "HOSTING PAYMENTS": rows "Renewed · 30 day" / "New bot · 1 Day", shop name · date, amount in $ on the right.

## Manage My Shop (per bot)
Header: "‹ Bot Hosting" back link, robot avatar, shop name, @username, RUNNING badge, pill "🛡 Bot admin <id>".
Scrolling chip tabs: Sales, Products, Categories, Users, Payment, Broadcast, Control.

- Sales: SALES (total revenue ₹, revenue today, orders today, revenue this month, orders this month, total orders); CUSTOMERS (users, resellers, banned, users wallet ₹); CATALOG (plans live / total); "🔥 Best sellers" (plan, sold count, ₹); "🧾 Recent orders" (plan, user id, time, ₹); note "The bot buys keys from your website wallet, so keep it topped up."
- Products: note "Selling prices in your bot (in ₹). A plan stays hidden from customers until a price above 0 is set. "cost" is what the bot pays you." Search box. One collapsible group per product ("NAME · N plans · N live"). Open group: emoji field + "Save emoji", "🛠 Maintenance off" toggle, "In stock" toggle, table PLAN | USER ₹ | RESELLER ₹ with each row "1 day LIVE cost ₹2.5 · sold 1" and two number inputs, "Save prices". Below: "🚀 Launch Bot plans" (Guild Glory style plans) with the same USER/RESELLER ₹ inputs and "Save launch prices".
- Categories: "Category mode ON/OFF" toggle (customers pick a category first); counters (categories n/30, products, in default group); each category row: emoji, name, "N products", "Choose products", Save, Delete; "ADD NEW CATEGORY" (emoji optional: custom emoji ID or normal emoji); DEFAULT GROUP name for uncategorised products.
- Users: search by id / username / name; filters All, Resellers, Banned; each user: name, Telegram id, wallet ₹, @username, buttons Balance, Prices, Make reseller, Ban.
- Payment: "Payment method" (only the ACTIVE method is used; FamPay and Paytm, each with its own gateway API key, masked once saved; Activate / Selected); "🏪 Shop details" (shop name, support @username shown on the Support button, USDT rate ₹ per $, reseller upgrade price); "Switches" (Bot maintenance, Payment maintenance, Reseller system) + "Save switches"; "AdminShops connection" (bot uses the seller's own API key automatically; optional field to paste another key, masked; empty = automatic).
- Broadcast: textarea, "0 / 3500", "SEND TO ALL USERS" ("goes to all N users of your bot").
- Control: "New products and durations reach your bot automatically every 2 minutes. Restart if your bot ever stops answering." + Restart.

## Model this implies
- Bot customers have their own ₹ wallet inside the bot and pay the seller through the seller's own payment gateway key; the bot then buys each key from the seller's website wallet in $ at the seller's cost ("cost ₹" = seller price converted to ₹).
- Seller sets user and reseller ₹ prices per plan; a plan with price 0 stays hidden.

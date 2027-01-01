# server/

Rules for the whole project are in the root `AGENTS.md`.

- A bot's event discount (`bot_discounts`: the all-zero product id is "all products"; a product's own row wins while it is on) is applied in one place, `offer` in `server/src/bot/catalog.js`, on top of the normal or reseller price, never on a customer's personal price; the sums (`discountPrice`, `discountBadge`, `pickDiscount` in `server/src/bot/plan-margins.js`, mirrored in `src/lib/bot-margins.ts`) stop at the owner's cost and at ₹1. The list, the price button (`salePriceLabel` in `server/src/bot/screens.js`) and the checkout all read that one plan price. Why: a sale must never sell below cost, and the button and the charge must always agree.

// What a bot owner earns on one bot sale, shared by the bot's Sales page and the owner's website dashboard so both always agree.
// Profit (owner's rule 2026-12-26) = what the customer paid - what the bot owner paid this shop for it. The cost is kept with each sale;
// a sale from before that uses the cost of the owner's last Load, and one whose cost nobody knows (an imported order) is left out.
// A key of the owner's own, and the reseller upgrade fee, cost nothing. Use with `FROM bot_orders o ${BOT_GAIN_JOINS}`.
export const BOT_GAIN = "(o.price_paise-COALESCE(o.cost_paise,CASE WHEN bp.own_stock OR op.id IS NOT NULL OR o.item='Reseller upgrade' THEN 0 END,pp.loaded_cost_paise))";
export const BOT_GAIN_JOINS = `LEFT JOIN bot_purchases bp ON bp.id=o.id LEFT JOIN bot_own_plans op ON op.id=o.plan_id
        LEFT JOIN bot_plan_prices pp ON pp.bot_id=o.bot_id AND pp.plan_id=o.plan_id`;

// Everything a bot keeps about one customer, for the website's "View all details" page. It only reads.
// Nothing here may name where a key came from (served_by, seller_order_id, direct_ref) or what it cost the shop.
const LIMIT = 200;
const rupees = paise => Number(paise ?? 0) / 100;
const id = value => (value == null ? null : String(value));
const text = value => (typeof value === 'string' ? value.slice(0, 200) : '');

export async function userDetails(pool, botId, user) {
  const args = [botId, user.tg_user_id];
  const rows = async sql => (await pool.query(sql, args)).rows;
  const [totals, referrer, purchases, deposits, wallet, spins, coupons, tickets, prices, adminLog] = await Promise.all([
    rows(`SELECT
      (SELECT count(*) FROM bot_purchases WHERE bot_id=$1 AND tg_user_id=$2) AS orders,
      (SELECT count(*) FROM bot_purchases WHERE bot_id=$1 AND tg_user_id=$2 AND status='completed') AS delivered,
      (SELECT count(*) FROM bot_purchases WHERE bot_id=$1 AND tg_user_id=$2 AND status='refunded') AS refunded,
      (SELECT COALESCE(sum(price_paise),0) FROM bot_purchases WHERE bot_id=$1 AND tg_user_id=$2 AND status='completed') AS spent,
      (SELECT count(*) FROM bot_deposits WHERE bot_id=$1 AND tg_user_id=$2) AS payments,
      (SELECT count(*) FROM bot_deposits WHERE bot_id=$1 AND tg_user_id=$2 AND status='paid') AS paid,
      (SELECT COALESCE(sum(amount_paise),0) FROM bot_deposits WHERE bot_id=$1 AND tg_user_id=$2 AND status='paid') AS paid_sum,
      (SELECT count(*) FROM bot_wallet_lines WHERE bot_id=$1 AND tg_user_id=$2) AS wallet_lines,
      (SELECT count(*) FROM bot_users WHERE bot_id=$1 AND referred_by=$2) AS referrals,
      (SELECT COALESCE(sum(amount_paise),0) FROM bot_referral_earnings WHERE bot_id=$1 AND referrer_id=$2) AS ref_earned`),
    rows('SELECT r.tg_user_id,r.name,r.username FROM bot_users u JOIN bot_users r ON r.bot_id=u.bot_id AND r.tg_user_id=u.referred_by WHERE u.bot_id=$1 AND u.tg_user_id=$2'),
    rows(`SELECT item,price_paise,status,paid_by,coupon_code,key_text,guild_id,own_stock,old_ref,old_note,old_details,created_at,settled_at
      FROM bot_purchases WHERE bot_id=$1 AND tg_user_id=$2 ORDER BY created_at DESC,id LIMIT ${LIMIT}`),
    rows(`SELECT amount_paise,status,gateway_order_id,old_details,created_at,paid_at FROM bot_deposits WHERE bot_id=$1 AND tg_user_id=$2 ORDER BY created_at DESC,id LIMIT ${LIMIT}`),
    rows(`SELECT delta_paise,note,by_admin,created_at FROM bot_wallet_lines WHERE bot_id=$1 AND tg_user_id=$2 ORDER BY created_at DESC,id LIMIT ${LIMIT}`),
    rows(`SELECT spin_day,prize_type,prize_value FROM bot_spins WHERE bot_id=$1 AND tg_user_id=$2 ORDER BY spin_day DESC LIMIT ${LIMIT}`),
    rows(`SELECT code,percent,used_at,created_at FROM bot_coupons WHERE bot_id=$1 AND tg_user_id=$2 ORDER BY created_at DESC LIMIT ${LIMIT}`),
    rows(`SELECT t.id,t.status,t.created_at,(SELECT count(*) FROM bot_ticket_messages m WHERE m.bot_id=t.bot_id AND m.ticket_id=t.id) AS messages
      FROM bot_tickets t WHERE t.bot_id=$1 AND t.tg_user_id=$2 ORDER BY t.created_at DESC LIMIT ${LIMIT}`),
    rows('SELECT count(*) AS n FROM bot_user_prices WHERE bot_id=$1 AND tg_user_id=$2'),
    rows(`SELECT action,details,created_at FROM bot_old_admin_log WHERE bot_id=$1 AND tg_user_id=$2 ORDER BY created_at DESC,id LIMIT ${LIMIT}`),
  ]);
  const t = totals[0], by = referrer[0];
  return {
    user: { user_id: String(user.tg_user_id), name: user.name, username: user.username, phone: user.phone ?? '', wallet_inr: rupees(user.wallet_paise),
      is_reseller: user.is_reseller, is_banned: user.is_banned, joined_at: user.created_at, custom_prices: Number(prices[0].n),
      referred_by: user.referred_by ? { user_id: id(user.referred_by), name: by?.name ?? '', username: by?.username ?? '' } : null,
      referrals: Number(t.referrals), ref_balance_inr: rupees(user.ref_balance_paise), ref_earned_inr: rupees(t.ref_earned) },
    totals: { orders: Number(t.orders), delivered: Number(t.delivered), refunded: Number(t.refunded), spent_inr: rupees(t.spent),
      payments: Number(t.payments), paid: Number(t.paid), paid_inr: rupees(t.paid_sum), wallet_lines: Number(t.wallet_lines) },
    orders: purchases.map(p => ({ item: p.item, price_inr: rupees(p.price_paise), status: p.status, paid_by: p.paid_by, coupon: p.coupon_code ?? '', key: p.key_text ?? '',
      guild_id: p.guild_id ?? '', own_stock: Boolean(p.own_stock), ref: p.old_ref ?? '', note: p.old_note ?? '', payment_ref: text(p.old_details?.gateway_ref),
      created_at: p.created_at, settled_at: p.settled_at })),
    payments: deposits.map(d => ({ amount_inr: rupees(d.amount_paise), status: d.status, ref: d.gateway_order_id || text(d.old_details?.gateway_ref), created_at: d.created_at, paid_at: d.paid_at })),
    wallet: wallet.map(w => ({ amount_inr: rupees(w.delta_paise), note: w.note, by_admin: id(w.by_admin), created_at: w.created_at })),
    spins: spins.map(s => ({ day: s.spin_day, prize: s.prize_type, value: s.prize_type === 'balance' ? rupees(s.prize_value) : Number(s.prize_value) })),
    coupons: coupons.map(c => ({ code: c.code, percent: c.percent, used_at: c.used_at, created_at: c.created_at })),
    tickets: tickets.map(k => ({ id: k.id, status: k.status, messages: Number(k.messages), created_at: k.created_at })),
    old_admin_log: adminLog.map(a => ({ action: a.action, details: a.details, created_at: a.created_at })),
    limit: LIMIT,
  };
}

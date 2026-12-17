import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { transaction } from './db/pool.js';
import { ApiError } from './errors.js';
import { audit, balanceAfter, idSchema, money, one, toCents } from './validation.js';

// Letters and digits that are not mistaken for each other when a code is typed by hand.
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newCreditCode(bytes = randomBytes(12)) {
  const text = [...bytes].map(b => LETTERS[b % LETTERS.length]).join('');
  return `BOT-${text.slice(0, 4)}-${text.slice(4, 8)}-${text.slice(8, 12)}`;
}
/** What the seller typed, as the code is stored: spaces dropped, capitals. */
export const cleanCreditCode = text => String(text ?? '').replace(/\s+/g, '').toUpperCase().slice(0, 40);

// A seller redeems a code: it works once, and its amount goes to that seller's bot credit (never the wallet).
export async function redeemCreditCode(client, userId, typed) {
  const code = cleanCreditCode(typed);
  const row = (await client.query('SELECT * FROM bot_credit_codes WHERE code=$1 FOR UPDATE', [code])).rows[0];
  // One answer for a wrong and a used code, so codes cannot be guessed at.
  if (!row || row.redeemed_by) throw new ApiError(400, 'This code is not valid or was already used');
  const user = one(await client.query("SELECT * FROM users WHERE id=$1 AND status='active' FOR UPDATE", [userId]));
  const after = balanceAfter(user.bot_credit_cents, Number(row.amount_cents), 'credit');
  await client.query('UPDATE users SET bot_credit_cents=$2,updated_at=now() WHERE id=$1', [userId, after]);
  await client.query('UPDATE bot_credit_codes SET redeemed_by=$2,redeemed_at=now() WHERE id=$1', [row.id, userId]);
  await client.query('INSERT INTO bot_credit_transactions(id,user_id,delta_cents,balance_after_cents,note) VALUES ($1,$2,$3,$4,$5)',
    [randomUUID(), userId, row.amount_cents, after, `Redeem code ${code}`]);
  return { added_cents: String(row.amount_cents), bot_credit_cents: String(after) };
}

// Admin → Bot Hosting: make, list and delete bot credit codes.
export function botCreditCodesRouter(pool) {
  const router = Router();
  const LIST = `SELECT c.id,c.code,c.amount_cents,c.created_at,c.redeemed_at,u.username AS redeemed_by FROM bot_credit_codes c LEFT JOIN users u ON u.id=c.redeemed_by`;
  router.get('/', async (req, res) => res.json({ data: (await pool.query(`${LIST} ORDER BY (c.redeemed_at IS NOT NULL),c.created_at DESC,c.id LIMIT 200`)).rows }));
  router.post('/', async (req, res) => {
    const input = z.object({ amount: money, count: z.number().int().min(1).max(50).default(1) }).strict().parse(req.body);
    const amount = toCents(input.amount);
    if (!amount) throw new ApiError(400, 'Amount must be greater than zero');
    const made = await transaction(pool, async client => {
      const rows = [];
      for (let i = 0; i < input.count; i++) rows.push(one(await client.query('INSERT INTO bot_credit_codes(id,code,amount_cents) VALUES ($1,$2,$3) RETURNING id,code,amount_cents,created_at', [randomUUID(), newCreditCode(), amount])));
      await audit(client, req, 'bot_credit_code_create', 'bot_credit_code', rows[0].id, { amountCents: amount, count: input.count });
      return rows;
    });
    res.status(201).json({ data: made });
  });
  router.delete('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await transaction(pool, async client => {
      const row = one(await client.query('SELECT * FROM bot_credit_codes WHERE id=$1 FOR UPDATE', [id]));
      if (row.redeemed_by) throw new ApiError(409, 'This code was already redeemed; it stays in the list as a record');
      await client.query('DELETE FROM bot_credit_codes WHERE id=$1', [id]);
      await audit(client, req, 'bot_credit_code_delete', 'bot_credit_code', id, { amountCents: Number(row.amount_cents) });
    });
    res.status(204).end();
  });
  return router;
}

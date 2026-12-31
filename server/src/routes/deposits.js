import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { refuseUsed } from '../deposit-refs.js';
import { ApiError } from '../errors.js';
import { audit, balanceAfter, creditedCents, idSchema, money, one, paged, pagination, toCents } from '../validation.js';

// Creating or approving a deposit adds balance, so a manager also needs the balances permission.
const needBalances = req => { if (req.admin.role !== 'admin' && !req.admin.permissions.includes('balances')) throw new ApiError(403, 'You do not have access to change balances'); };

export function depositsRouter(pool) {
  const router = Router();
  router.get('/', async (req, res) => {
    const p = pagination(req.query);
    const status = z.enum(['pending','approved','rejected']).optional().parse(req.query.status);
    const search = p.q.toLowerCase();
    const filter = 'WHERE ($1::text IS NULL OR d.status=$1) AND (strpos(lower(d.reference),$2)>0 OR strpos(lower(u.username),$2)>0)';
    const count = await pool.query(`SELECT count(*) AS total FROM deposits d JOIN users u ON u.id=d.user_id ${filter}`, [status ?? null, search]);
    const result = await pool.query(`SELECT d.*,u.username FROM deposits d JOIN users u ON u.id=d.user_id ${filter} ORDER BY d.created_at DESC,d.id LIMIT $3 OFFSET $4`, [status ?? null, search, p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  router.post('/', async (req, res) => {
    needBalances(req);
    const input = z.object({ userId: idSchema, amount: money, reference: z.string().trim().min(1).max(100), method: z.enum(['upi','usdt','manual']).default('manual'), note: z.string().max(1000).default('') }).strict().parse(req.body);
    const amount = toCents(input.amount); if (!amount) throw new ApiError(400, 'Amount must be greater than zero');
    const id = randomUUID();
    const result = await transaction(pool, async client => {
      const user = one(await client.query('SELECT username FROM users WHERE id=$1', [input.userId]));
      await refuseUsed(client, input.reference, ['pending', 'approved']);
      const row = one(await client.query('INSERT INTO deposits(id,user_id,amount_cents,reference,note,method) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [id, input.userId, amount, input.reference, input.note, input.method]));
      await audit(client, req, 'deposit_create', 'deposit', id, { username: user.username, amountCents: amount }); return row;
    });
    res.status(201).json(result);
  });
  // Approval is the admin confirming the payment arrived; the wallet is credited exactly once at the seller's deposit rate.
  router.post('/:id/review', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = z.object({ status: z.enum(['approved','rejected']) }).strict().parse(req.body);
    if (input.status === 'approved') needBalances(req);
    const result = await transaction(pool, async client => {
      const deposit = one(await client.query('SELECT * FROM deposits WHERE id=$1 FOR UPDATE', [id]));
      if (deposit.status === input.status) return deposit; // An identical review is idempotent.
      if (deposit.status !== 'pending') throw new ApiError(409, 'Deposit has already been reviewed');
      // Two deposits may name one payment (sent twice before this check existed): only the first one approved adds balance.
      if (input.status === 'approved') await refuseUsed(client, deposit.reference, ['approved'], id);
      const user = one(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [deposit.user_id]));
      let credited = null;
      if (input.status === 'approved') {
        credited = creditedCents(deposit.amount_cents, user.deposit_rate_bp);
        const after = balanceAfter(user.balance_cents, credited, 'credit');
        await client.query('UPDATE users SET balance_cents=$2,updated_at=now() WHERE id=$1', [user.id, after]);
        await client.query('INSERT INTO balance_transactions(id,user_id,delta_cents,balance_after_cents,deposit_id,note) VALUES ($1,$2,$3,$4,$5,$6)', [randomUUID(), user.id, credited, after, id, `Deposit: ${deposit.reference}`]);
      }
      const row = one(await client.query('UPDATE deposits SET status=$2,reviewed_at=now(),credited_cents=$3 WHERE id=$1 RETURNING *', [id, input.status, credited]));
      await audit(client, req, input.status === 'approved' ? 'deposit_approve' : 'deposit_reject', 'deposit', id, { username: user.username, amountCents: Number(deposit.amount_cents), creditedCents: credited });
      return row;
    });
    res.json(result);
  });
  return router;
}

import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { tokenHash } from './auth.js';
import { transaction } from './db/pool.js';
import { ApiError } from './errors.js';
import { audit, idSchema, one, paged, pagination } from './validation.js';

// Complaint chats with the main admin; each chat is a numbered ticket that the admin closes when it is solved.
// A ticket belongs to the shop user who started it, or to a guest (not signed in) who gave a name, Telegram ID and phone
// and holds the ticket's secret. Only the writer and the main admin read it, so a sub-seller can safely complain about
// their own reseller. src/lib/complaints.ts mirrors these limits; change both together.
export const COMPLAINT = { bodyMax: 2000, nameMin: 2, nameMax: 60, telegramMin: 2, telegramMax: 60, phoneMin: 6, phoneMax: 20,
  maxOpen: 3, maxMessages: 200, burst: 20, burstMinutes: 10, guestOpenMax: 300 };
const body = z.string().trim().min(1).max(COMPLAINT.bodyMax);
const startSchema = z.object({ body }).strict();
const guestSchema = z.object({ name: z.string().trim().min(COMPLAINT.nameMin).max(COMPLAINT.nameMax),
  telegram: z.string().trim().min(COMPLAINT.telegramMin).max(COMPLAINT.telegramMax),
  phone: z.string().trim().regex(/^\+?[0-9][0-9 -]*$/, 'Use digits only').min(COMPLAINT.phoneMin).max(COMPLAINT.phoneMax), body }).strict();
const ticketToken = z.string().regex(/^ct_[0-9a-f]{64}$/);
const TICKET = 'id,number,subject,status,created_at,updated_at';
const messages = (db, id) => db.query('SELECT id,from_admin,body,created_at FROM complaint_messages WHERE complaint_id=$1 ORDER BY id', [id]).then(r => r.rows);
// The first line of the first message names the ticket in lists.
const subjectOf = text => text.split('\n')[0].trim().slice(0, 120) || 'Complaint';
// Refuses a message in a closed or over-long ticket and a burst of messages; the caller holds the ticket's row lock.
async function mayWrite(client, complaint, fromAdmin) {
  if (complaint.status !== 'open') throw new ApiError(409, 'This chat is closed');
  const count = await client.query(`SELECT count(*) AS n,count(*) FILTER (WHERE from_admin=false AND created_at>now()-make_interval(mins => $2)) AS recent
    FROM complaint_messages WHERE complaint_id=$1`, [complaint.id, COMPLAINT.burstMinutes]);
  if (Number(count.rows[0].n) >= COMPLAINT.maxMessages) throw new ApiError(409, 'This chat is full. Please start a new one.');
  if (!fromAdmin && Number(count.rows[0].recent) >= COMPLAINT.burst) throw new ApiError(429, 'Too many messages. Please wait a few minutes.');
}
async function addMessage(client, id, text, fromAdmin) {
  await client.query('INSERT INTO complaint_messages(complaint_id,from_admin,body) VALUES ($1,$2,$3)', [id, fromAdmin, text]);
  await client.query(`UPDATE complaints SET updated_at=now(),${fromAdmin ? 'user_unread=true,admin_unread=false' : 'admin_unread=true'} WHERE id=$1`, [id]);
}

/** For a signed-in shop user: only their own tickets. The username is all the admin needs. */
export function complaintsRouter(pool) {
  const router = Router();
  router.get('/', async (req, res) => {
    const result = await pool.query(`SELECT ${TICKET},user_unread AS unread FROM complaints WHERE user_id=$1 ORDER BY updated_at DESC,id LIMIT 50`, [req.admin.id]);
    res.json({ data: result.rows });
  });
  router.post('/', async (req, res) => {
    const input = startSchema.parse(req.body);
    const id = randomUUID();
    const row = await transaction(pool, async client => {
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.admin.id]);   // one ticket at a time per user
      const open = await client.query("SELECT count(*) AS n FROM complaints WHERE user_id=$1 AND status='open'", [req.admin.id]);
      if (Number(open.rows[0].n) >= COMPLAINT.maxOpen) throw new ApiError(409, `You already have ${COMPLAINT.maxOpen} open chats. Please write in one of them.`);
      const made = one(await client.query('INSERT INTO complaints(id,user_id,subject) VALUES ($1,$2,$3) RETURNING id,number', [id, req.admin.id, subjectOf(input.body)]));
      await addMessage(client, id, input.body, false);
      return made;
    });
    res.status(201).json({ id: row.id, number: Number(row.number) });
  });
  router.get('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const row = one(await pool.query(`UPDATE complaints SET user_unread=false WHERE id=$1 AND user_id=$2 RETURNING ${TICKET}`, [id, req.admin.id]));
    res.json({ ...row, messages: await messages(pool, id) });
  });
  router.post('/:id/messages', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = startSchema.parse(req.body);
    await transaction(pool, async client => {
      const complaint = one(await client.query('SELECT id,status FROM complaints WHERE id=$1 AND user_id=$2 FOR UPDATE', [id, req.admin.id]));
      await mayWrite(client, complaint, false);
      await addMessage(client, id, input.body, false);
    });
    res.status(201).json({ ok: true });
  });
  return router;
}

/** For someone who is not signed in. Nothing here is readable without the ticket's own secret, which is returned once at the start. */
export function guestComplaintsRouter(pool) {
  const router = Router();
  const mine = (db, token, lock = '') => db.query(`SELECT id,status FROM complaints WHERE guest_token_hash=$1 ${lock}`, [tokenHash(ticketToken.parse(token))]).then(one);
  router.post('/start', async (req, res) => {
    const input = guestSchema.parse(req.body);
    const id = randomUUID(), token = `ct_${randomBytes(32).toString('hex')}`;
    const row = await transaction(pool, async client => {
      // Guests are not accounts, so the total of their open tickets is capped instead: a flood cannot bury the admin's list.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('guest_complaints'))");
      const open = await client.query("SELECT count(*) AS n FROM complaints WHERE user_id IS NULL AND status='open'");
      if (Number(open.rows[0].n) >= COMPLAINT.guestOpenMax) throw new ApiError(429, 'Too many requests right now. Please try again later.');
      const made = one(await client.query(`INSERT INTO complaints(id,guest_name,guest_telegram,guest_phone,guest_token_hash,subject)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING number`, [id, input.name, input.telegram, input.phone, tokenHash(token), subjectOf(input.body)]));
      await addMessage(client, id, input.body, false);
      return made;
    });
    res.status(201).json({ token, number: Number(row.number) });
  });
  router.post('/read', async (req, res) => {
    const { token } = z.object({ token: ticketToken }).strict().parse(req.body);
    const row = one(await pool.query(`UPDATE complaints SET user_unread=false WHERE guest_token_hash=$1 RETURNING ${TICKET},guest_name`, [tokenHash(token)]));
    const { id, ...ticket } = row;
    res.json({ ...ticket, messages: await messages(pool, id) });
  });
  router.post('/send', async (req, res) => {
    const input = z.object({ token: ticketToken, body }).strict().parse(req.body);
    await transaction(pool, async client => {
      const complaint = await mine(client, input.token, 'FOR UPDATE');
      await mayWrite(client, complaint, false);
      await addMessage(client, complaint.id, input.body, false);
    });
    res.status(201).json({ ok: true });
  });
  return router;
}

/** For the main admin: every ticket, with who wrote it (and which reseller a sub-seller is under, or a guest's contact). */
export function adminComplaintsRouter(pool) {
  const router = Router();
  const FROM = 'FROM complaints c LEFT JOIN users u ON u.id=c.user_id LEFT JOIN users p ON p.id=u.parent_id';
  const COLS = `c.id,c.number,c.subject,c.status,c.admin_unread AS unread,c.created_at,c.updated_at,c.user_id,u.username,u.tier,
    p.username AS parent_username,c.guest_name,c.guest_telegram,c.guest_phone`;
  router.get('/count', async (req, res) => {
    const row = (await pool.query("SELECT count(*) FILTER (WHERE status='open') AS open,count(*) FILTER (WHERE admin_unread) AS unread FROM complaints")).rows[0];
    res.json({ open: Number(row.open), unread: Number(row.unread) });
  });
  router.get('/', async (req, res) => {
    const p = pagination(req.query);
    const status = z.enum(['open','closed']).optional().parse(req.query.status || undefined);
    const search = p.q.toLowerCase().replace(/^#/, '');
    const filter = `WHERE ($1::text IS NULL OR c.status=$1) AND (c.number::text=$2 OR strpos(lower(c.subject),$2)>0
      OR strpos(lower(concat_ws(' ',u.username,p.username,c.guest_name,c.guest_telegram,c.guest_phone)),$2)>0)`;
    const count = await pool.query(`SELECT count(*) AS total ${FROM} ${filter}`, [status ?? null, search]);
    const result = await pool.query(`SELECT ${COLS} ${FROM} ${filter} ORDER BY c.admin_unread DESC,c.updated_at DESC,c.id LIMIT $3 OFFSET $4`,
      [status ?? null, search, p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  router.get('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    one(await pool.query('UPDATE complaints SET admin_unread=false WHERE id=$1 RETURNING id', [id]));
    const row = one(await pool.query(`SELECT ${COLS} ${FROM} WHERE c.id=$1`, [id]));
    res.json({ ...row, messages: await messages(pool, id) });
  });
  router.post('/:id/messages', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = startSchema.parse(req.body);
    await transaction(pool, async client => {
      const complaint = one(await client.query('SELECT id,status FROM complaints WHERE id=$1 FOR UPDATE', [id]));
      await mayWrite(client, complaint, true);
      await addMessage(client, id, input.body, true);
    });
    res.status(201).json({ ok: true });
  });
  // Solved = closed: nobody can write in it any more until the admin reopens it.
  router.post('/:id/status', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { status } = z.object({ status: z.enum(['open','closed']) }).strict().parse(req.body);
    await transaction(pool, async client => {
      const before = one(await client.query('SELECT status FROM complaints WHERE id=$1 FOR UPDATE', [id]));
      if (before.status === status) return;
      await client.query('UPDATE complaints SET status=$2,user_unread=true,admin_unread=false,updated_at=now() WHERE id=$1', [id, status]);
      await audit(client, req, status === 'closed' ? 'complaint_close' : 'complaint_reopen', 'complaint', id);
    });
    res.json({ ok: true, status });
  });
  return router;
}

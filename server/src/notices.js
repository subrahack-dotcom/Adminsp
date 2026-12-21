import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { transaction } from './db/pool.js';
import { ApiError } from './errors.js';
import { audit, idSchema, one, paged, pagination } from './validation.js';
import { pushRoutes } from './push.js';

// Notifications from the main admin to shop users (owner's rules, 2026-12-21): sent to everyone, to one kind of account or to one user; each
// user gets their own copy, sees it once as a pop-up, keeps it under the bell, may delete it, and a copy is removed
// KEEP_DAYS after it was read. src/lib/notifications.ts mirrors NOTICE and the send schema; change both together.
export const NOTICE = { titleMax: 80, bodyMax: 1000, keepDays: 2, listMax: 100 };
// Who a notification goes to: every account, one kind of account, or one user (userId). Users, resellers and pro resellers
// are the admin's own accounts of that type; a sub-seller belongs to a seller and is reached only by 'sub' (or 'all').
export const AUDIENCES = { all: 'TRUE', user: "parent_id IS NULL AND tier='user'", reseller: "parent_id IS NULL AND tier='reseller'",
  pro: "parent_id IS NULL AND tier='pro'", sub: 'parent_id IS NOT NULL' };
const sendSchema = z.object({ title: z.string().trim().max(NOTICE.titleMax).default(''), body: z.string().trim().min(1).max(NOTICE.bodyMax),
  userId: idSchema.optional(), audience: z.enum(Object.keys(AUDIENCES)).optional() }).strict()
  .refine(v => !(v.userId && v.audience), 'Choose one user or one group, not both');
const copyId = z.string().regex(/^[1-9]\d{0,17}$/);
const EXPIRED = `read_at IS NOT NULL AND read_at < now() - make_interval(days => ${NOTICE.keepDays})`;

/** Removes every copy read more than two days ago; the server runs it on a timer, and a user's own list does it for that user. */
export const purgeReadNotices = async (db, userId = null) => {
  const gone = (await db.query(`DELETE FROM user_notices WHERE ${EXPIRED} AND ($1::uuid IS NULL OR user_id=$1)`, [userId])).rowCount;
  // A notification the server wrote itself is of no use once nobody holds a copy.
  if (!userId) await db.query('DELETE FROM notices n WHERE n.auto AND NOT EXISTS (SELECT 1 FROM user_notices c WHERE c.notice_id=n.id)');
  return gone;
};

/** A notification the server writes itself (automatic Load): to one user, or to the main admin when userId is null. Never shown in the admin's "sent" list. */
export async function systemNotice(db, { title = '', body, userId = null }) {
  const name = userId ? (await db.query('SELECT username FROM users WHERE id=$1', [userId])).rows[0]?.username : 'admin';
  if (!name) return null;
  const id = randomUUID();
  await db.query("INSERT INTO notices(id,title,body,to_all,to_username,recipients,created_by,auto) VALUES ($1,$2,$3,false,$4,1,'auto',true)",
    [id, String(title).slice(0, NOTICE.titleMax), String(body).slice(0, NOTICE.bodyMax), name]);
  await db.query('INSERT INTO user_notices(notice_id,user_id,for_admin) VALUES ($1,$2,$3)', [id, userId, !userId]);
  return id;
}

/** A notification the server writes itself for many shop users at once (shop news): one copy each. Never shown in the admin's "sent" list. */
export async function groupNotice(db, { title = '', body, userIds }) {
  if (!userIds.length) return null;
  const id = randomUUID();
  await db.query("INSERT INTO notices(id,title,body,to_all,to_username,recipients,created_by,auto) VALUES ($1,$2,$3,false,NULL,$4,'auto',true)",
    [id, String(title).slice(0, NOTICE.titleMax), String(body).slice(0, NOTICE.bodyMax), userIds.length]);
  await db.query('INSERT INTO user_notices(notice_id,user_id) SELECT $1,unnest($2::uuid[])', [id, userIds]);
  return id;
}

/** For a signed-in shop user: only their own copies. With admin: the main admin's own copies (mounted admin-only). */
export function noticesRouter(pool, { admin = false } = {}) {
  const router = Router();
  // $1 is the owner of the copies: the user's id, or `true` for the main admin's.
  const MINE = admin ? 'for_admin=$1' : 'user_id=$1', me = req => (admin ? true : req.admin.id);
  pushRoutes(router, pool, { mine: MINE, me, admin });   // before '/:id'
  router.get('/', async (req, res) => {
    await purgeReadNotices(pool, admin ? null : req.admin.id);
    const rows = (await pool.query(`SELECT c.id,n.title,n.body,n.created_at,c.read_at FROM user_notices c JOIN notices n ON n.id=c.notice_id
      WHERE c.${MINE} ORDER BY c.id DESC LIMIT $2`, [me(req), NOTICE.listMax])).rows;
    res.json({ data: rows.map(r => ({ ...r, id: String(r.id) })), unread: rows.filter(r => !r.read_at).length, keep_days: NOTICE.keepDays });
  });
  // Closing the pop-up is reading it: from then on the two days run. A second call changes nothing.
  router.post('/:id/read', async (req, res) => {
    const id = copyId.parse(req.params.id);
    // The admin looking through Secure Access must not use up the user's pop-up: it stays unread for the user.
    if (req.admin.viaAdmin) return res.json({ ok: true });
    await transaction(pool, async client => {
      const row = one(await client.query(`SELECT notice_id,read_at FROM user_notices WHERE id=$2 AND ${MINE} FOR UPDATE`, [me(req), id]));
      if (row.read_at) return;
      await client.query('UPDATE user_notices SET read_at=now() WHERE id=$1', [id]);
      await client.query('UPDATE notices SET read_count=read_count+1 WHERE id=$1', [row.notice_id]);
    });
    res.json({ ok: true });
  });
  router.delete('/:id', async (req, res) => {
    one(await pool.query(`DELETE FROM user_notices WHERE id=$2 AND ${MINE} RETURNING id`, [me(req), copyId.parse(req.params.id)]));
    res.json({ ok: true });
  });
  router.delete('/', async (req, res) => {
    const gone = await pool.query(`DELETE FROM user_notices WHERE ${MINE}`, [me(req)]);
    res.json({ ok: true, deleted: gone.rowCount });
  });
  return router;
}

/** For the main admin: send to all users or to one, see what was sent, and take one back from everyone. */
export function adminNoticesRouter(pool) {
  const router = Router();
  router.get('/', async (req, res) => {
    const p = pagination(req.query);
    const count = await pool.query('SELECT count(*) AS total FROM notices WHERE NOT auto');
    const result = await pool.query(`SELECT id,title,body,to_all,to_username,audience,recipients,read_count,created_at FROM notices WHERE NOT auto
      ORDER BY created_at DESC,id LIMIT $1 OFFSET $2`, [p.limit, p.offset]);
    res.json(paged(result.rows, count, p));
  });
  router.post('/', async (req, res) => {
    const input = sendSchema.parse(req.body);
    const id = randomUUID();
    const sent = await transaction(pool, async client => {
      const one_ = input.userId ? one(await client.query('SELECT id,username FROM users WHERE id=$1', [input.userId])) : null;
      const audience = one_ ? 'one' : input.audience ?? 'all';
      await client.query('INSERT INTO notices(id,title,body,to_all,to_username,created_by,audience) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id, input.title, input.body, audience === 'all', one_?.username ?? null, req.admin?.username ?? 'admin', audience]);
      // The group is a fixed piece of SQL picked from AUDIENCES by a validated name; nothing typed by anyone reaches the query text.
      const made = one_ ? await client.query('INSERT INTO user_notices(notice_id,user_id) VALUES ($1,$2)', [id, one_.id])
        : await client.query(`INSERT INTO user_notices(notice_id,user_id) SELECT $1,id FROM users WHERE ${AUDIENCES[audience]}`, [id]);
      if (!made.rowCount) throw new ApiError(409, audience === 'all' ? 'There are no users to send this to yet' : 'There is nobody in that group yet');
      await client.query('UPDATE notices SET recipients=$2 WHERE id=$1', [id, made.rowCount]);
      await audit(client, req, 'notice_send', 'notice', id, { to: one_?.username ?? audience, recipients: made.rowCount });
      return made.rowCount;
    });
    res.status(201).json({ id, recipients: sent });
  });
  // Takes the notification out of every user's bell too.
  router.delete('/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await transaction(pool, async client => {
      one(await client.query('DELETE FROM notices WHERE id=$1 RETURNING id', [id]));
      await audit(client, req, 'notice_delete', 'notice', id);
    });
    res.json({ ok: true });
  });
  return router;
}

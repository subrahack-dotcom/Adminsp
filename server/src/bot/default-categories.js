// Default categories for hosted bots (owner's rule, 2026-12-17): the shop admin keeps one list of categories with products in them.
// When a bot owner loads products, each category that holds a loaded product is made in their bot by itself and the product is put in it.
// A product may sit in several default categories (2026-12-19) and is then put in each of them.
// A product the bot owner already placed in one of their own categories is left where it is; the bot owner can still change everything afterwards.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { audit, idSchema, one } from '../validation.js';

export const MAX_DEFAULT_CATEGORIES = 30;
const key = name => String(name ?? '').trim().toLowerCase();

/** The admin's list in the order it was made: [{ id, name, emoji_id, products: [{ id, name }] }]. */
export async function defaultCategories(db) {
  const cats = await db.query('SELECT id,name,emoji_id FROM bot_default_categories ORDER BY created_at,id');
  if (!cats.rows.length) return [];
  const links = await db.query('SELECT l.category_id,p.id,p.name FROM bot_default_category_products l JOIN products p ON p.id=l.product_id ORDER BY p.name,p.id');
  return cats.rows.map(c => ({ ...c, products: links.rows.filter(l => l.category_id === c.id).map(l => ({ id: l.id, name: l.name })) }));
}
/**
 * Every default category a product of a bot belongs to, in the admin's order. The shop's own products match by ID; a bot on the real admin
 * shop's API has its own copies of the same products, so those match by name.
 */
export function defaultCategoriesOf(defaults, product) {
  const byId = defaults.filter(c => c.products.some(p => p.id === product.id));
  return byId.length ? byId : defaults.filter(c => c.products.some(p => key(p.name) === key(product.name)));
}

/** After a Load: makes the missing categories in the bot and files the loaded products. Returns how many categories were made and products filed. */
export async function applyDefaultCategories(pool, bot, products, maxCategories) {
  const defaults = await defaultCategories(pool);
  const wanted = products.filter(p => !p.own).map(p => ({ product: p, categories: defaultCategoriesOf(defaults, p) })).filter(w => w.categories.length);
  if (!wanted.length) return { created: 0, placed: 0 };
  return transaction(pool, async client => {
    await client.query('SELECT id FROM hosted_bots WHERE id=$1 FOR UPDATE', [bot.id]);
    const mine = (await client.query('SELECT id,name FROM bot_categories WHERE bot_id=$1', [bot.id])).rows;
    const links = (await client.query('SELECT cp.product_id,c.name FROM bot_category_products cp JOIN bot_categories c ON c.id=cp.category_id WHERE c.bot_id=$1', [bot.id])).rows;
    // The bot owner's own arrangement wins: a product they put in a category that is not one of its default ones is left exactly as it is.
    const moved = new Set(wanted.filter(w => links.some(l => l.product_id === w.product.id && !w.categories.some(c => key(c.name) === key(l.name)))).map(w => w.product.id));
    let created = 0, placed = 0;
    // In the admin's order, so the bot lists the categories the way the admin arranged them.
    for (const category of defaults) {
      const items = wanted.filter(w => w.categories.some(c => c.id === category.id) && !moved.has(w.product.id));
      if (!items.length) continue;
      let target = mine.find(c => key(c.name) === key(category.name));
      if (!target) {
        if (mine.length >= maxCategories) continue;
        target = (await client.query("INSERT INTO bot_categories(id,bot_id,name,emoji_id,created_at) VALUES ($1,$2,$3,$4,now() + $5 * interval '1 millisecond') RETURNING id,name",
          [randomUUID(), bot.id, category.name, category.emoji_id, created])).rows[0];
        mine.push(target); created++;
      }
      for (const { product } of items) {
        placed += (await client.query('INSERT INTO bot_category_products(category_id,product_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [target.id, product.id])).rowCount;
      }
    }
    // New categories only show to customers in category mode, so making them switches it on.
    if (created) await client.query('UPDATE hosted_bots SET category_mode=true WHERE id=$1', [bot.id]);
    return { created, placed };
  });
}

const nameInput = z.string().trim().min(1).max(30);
// The admin has no bot of their own to take premium emojis from, so a default category carries a normal emoji only.
const emojiInput = z.string().trim().max(20).refine(v => !/^\d+$/.test(v), 'Use a normal emoji');
const stored = value => (value ? `unicode:${value.replace(/^unicode:/, '')}` : '');
const taken = error => { if (error?.code === '23505') throw new ApiError(409, 'You already have a default category with this name'); throw error; };

/** Admin → Bot Hosting → Default categories. Mounted on the admin's hosted-bots router. */
export function defaultCategoryRoutes(router, pool) {
  const own = async id => one(await pool.query('SELECT * FROM bot_default_categories WHERE id=$1', [idSchema.parse(id)]));
  router.get('/default-categories', async (req, res) => {
    const products = await pool.query("SELECT id,name FROM products WHERE active=true AND source IN ('upstream','stock','bantibhaiya') ORDER BY name,id");
    const cats = await defaultCategories(pool);
    // multi tells the website that a product may be switched on in several categories.
    res.json({ max: MAX_DEFAULT_CATEGORIES, multi: true, products: products.rows,
      categories: cats.map(c => ({ id: c.id, name: c.name, emoji: c.emoji_id.replace(/^unicode:/, ''), pids: c.products.map(p => p.id) })) });
  });
  router.post('/default-categories', async (req, res) => {
    const input = z.object({ name: nameInput, emoji: emojiInput }).strict().parse(req.body);
    const row = await transaction(pool, async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('bot-default-categories'))");
      const count = await client.query('SELECT count(*) AS total FROM bot_default_categories');
      if (Number(count.rows[0].total) >= MAX_DEFAULT_CATEGORIES) throw new ApiError(409, `You can have at most ${MAX_DEFAULT_CATEGORIES} default categories`);
      const made = one(await client.query('INSERT INTO bot_default_categories(id,name,emoji_id) VALUES ($1,$2,$3) RETURNING id,name', [randomUUID(), input.name, stored(input.emoji)]).catch(taken));
      await audit(client, req, 'bot_default_category_add', 'bot_default_category', made.id, { name: made.name });
      return made;
    });
    res.status(201).json(row);
  });
  router.post('/default-categories/:cid', async (req, res) => {
    const cat = await own(req.params.cid);
    const input = z.object({ name: nameInput, emoji: emojiInput }).strict().parse(req.body);
    await pool.query('UPDATE bot_default_categories SET name=$2,emoji_id=$3 WHERE id=$1', [cat.id, input.name, stored(input.emoji)]).catch(taken);
    res.json({ ok: true });
  });
  router.delete('/default-categories/:cid', async (req, res) => {
    const cat = await own(req.params.cid);
    await transaction(pool, async client => {
      await client.query('DELETE FROM bot_default_categories WHERE id=$1', [cat.id]);
      await audit(client, req, 'bot_default_category_delete', 'bot_default_category', cat.id, { name: cat.name });
    });
    res.status(204).end();
  });
  // A product may sit in several default categories: switching it on here leaves the others as they are.
  router.post('/default-categories/:cid/products', async (req, res) => {
    const cat = await own(req.params.cid);
    const input = z.object({ pid: idSchema, on: z.boolean() }).strict().parse(req.body);
    if (input.on) {
      one(await pool.query('SELECT id FROM products WHERE id=$1 AND active=true', [input.pid]));
      await pool.query('INSERT INTO bot_default_category_products(category_id,product_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [cat.id, input.pid]);
    } else await pool.query('DELETE FROM bot_default_category_products WHERE category_id=$1 AND product_id=$2', [cat.id, input.pid]);
    res.json({ ok: true });
  });
}

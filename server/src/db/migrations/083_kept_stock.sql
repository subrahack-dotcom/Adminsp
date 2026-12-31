-- Own stock survives the main shop (owner's rule, 2026-12-30). A bot owner's keys are saved under a plan's id; when that plan or its
-- product left the shop, the keys stayed in the database but showed nowhere and were not sold. This table keeps, per bot, the product
-- and plan name of every plan its owner put keys on, so the bot goes on selling those keys from own stock alone.
-- custom = a plan the bot owner added to a shop product (sold only from own stock).
CREATE TABLE bot_kept_plans (
  bot_id uuid NOT NULL REFERENCES hosted_bots(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL,
  product_id uuid NOT NULL,
  product_name text NOT NULL,
  label text NOT NULL,
  custom boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, plan_id)
);
CREATE INDEX bot_kept_plans_plan ON bot_kept_plans(plan_id);
CREATE INDEX bot_kept_plans_product ON bot_kept_plans(product_id);
-- A plan the real admin shop no longer lists at all (loadDirect), as opposed to one it lists as switched off.
ALTER TABLE bot_direct_plans ADD COLUMN gone boolean NOT NULL DEFAULT false;

-- Plans that still exist (on sale, switched off or hidden): names from the shop itself.
INSERT INTO bot_kept_plans(bot_id,plan_id,product_id,product_name,label)
SELECT k.bot_id,k.plan_id,COALESCE(p.id,dp.id),COALESCE(p.name,dp.name),COALESCE(pl.label,dl.label)
FROM (SELECT DISTINCT bot_id,plan_id FROM bot_own_keys) k
  LEFT JOIN product_plans pl ON pl.id=k.plan_id LEFT JOIN products p ON p.id=pl.product_id
  LEFT JOIN bot_direct_plans dl ON dl.id=k.plan_id AND dl.bot_id=k.bot_id LEFT JOIN bot_direct_products dp ON dp.id=dl.product_id
WHERE COALESCE(p.id,dp.id) IS NOT NULL;

-- Plans already deleted, with unsold keys: the bot's own log has one line per upload with the names, written in the same transaction as
-- its keys, so both carry the same time. A plan whose uploads name more than one product or plan is left alone (its owner moves the keys).
-- The old product id is used when it is known, so the bot's settings for the product fit again; else one id per bot and product name.
INSERT INTO bot_kept_plans(bot_id,plan_id,product_id,product_name,label)
SELECT n.bot_id,n.plan_id,
  COALESCE((SELECT g.product_id FROM deleted_plans d JOIN deleted_products g ON g.source=d.source AND g.source_ref=d.source_ref WHERE d.plan_id=n.plan_id LIMIT 1),
    overlay(overlay(md5(n.bot_id::text || lower(btrim(n.product))) placing '4' from 13 for 1) placing '8' from 17 for 1)::uuid),
  n.product,n.label
FROM (
  SELECT k.bot_id,k.plan_id,min(m.part[1]) AS product,min(m.part[2]) AS label
  FROM bot_own_keys k JOIN bot_events e ON e.bot_id=k.bot_id AND e.created_at=k.created_at
    CROSS JOIN LATERAL (SELECT regexp_match(e.line,'^\d+ key\(s\) added to your own stock: (.+) — (.+)$') AS part) m
  WHERE k.purchase_id IS NULL AND m.part IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM bot_own_plans o WHERE o.id=k.plan_id)
    AND NOT EXISTS (SELECT 1 FROM bot_kept_plans x WHERE x.bot_id=k.bot_id AND x.plan_id=k.plan_id)
  GROUP BY k.bot_id,k.plan_id HAVING count(DISTINCT m.part)=1
) n;

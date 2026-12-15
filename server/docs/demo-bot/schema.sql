
create table public.bot_users (
  telegram_id bigint primary key,
  first_name text not null default '',
  username text,
  country text not null default 'IN',
  balance numeric(12,2) not null default 0,
  ref_balance numeric(12,2) not null default 0,
  referred_by bigint,
  is_reseller boolean not null default false,
  is_banned boolean not null default false,
  state text,
  state_payload jsonb not null default '{}'::jsonb,
  joined_at timestamptz not null default now()
);
create index on public.bot_users (referred_by);

create table public.telegram_updates (update_id bigint primary key, created_at timestamptz not null default now());

create table public.categories (id uuid primary key default gen_random_uuid(), name text not null, emoji text not null default '🛒', sort int not null default 0);
create table public.products (id uuid primary key default gen_random_uuid(), category_id uuid not null references public.categories(id) on delete cascade, name text not null, emoji text not null default '', is_active boolean not null default true);
create index on public.products (category_id);
create table public.plans (id uuid primary key default gen_random_uuid(), product_id uuid not null references public.products(id) on delete cascade, label text not null, price numeric(12,2) not null, reseller_price numeric(12,2), sort int not null default 0);
create index on public.plans (product_id);
create table public.keys (id uuid primary key default gen_random_uuid(), plan_id uuid not null references public.plans(id) on delete cascade, key_text text not null, is_sold boolean not null default false, sold_to bigint, sold_at timestamptz, created_at timestamptz not null default now());
create index on public.keys (plan_id, is_sold);
create table public.orders (id uuid primary key default gen_random_uuid(), telegram_id bigint not null, plan_id uuid not null references public.plans(id), key_id uuid references public.keys(id), amount numeric(12,2) not null, created_at timestamptz not null default now());
create index on public.orders (telegram_id, created_at desc);
create index on public.orders (created_at);
create table public.deposits (id uuid primary key default gen_random_uuid(), telegram_id bigint not null, amount numeric(12,2) not null, utr text not null, status text not null default 'pending', created_at timestamptz not null default now());
create index on public.deposits (telegram_id, created_at desc);
create table public.referral_earnings (id uuid primary key default gen_random_uuid(), referrer_id bigint not null, order_id uuid not null references public.orders(id), amount numeric(12,2) not null, created_at timestamptz not null default now());
create index on public.referral_earnings (referrer_id);
create table public.spins (telegram_id bigint not null, spin_date date not null, prize_type text not null, prize_value numeric(12,2) not null default 0, primary key (telegram_id, spin_date));
create table public.coupons (code text primary key, percent int not null, telegram_id bigint not null, used boolean not null default false, created_at timestamptz not null default now());
create table public.services (id uuid primary key default gen_random_uuid(), name text not null, sort int not null default 0);
create table public.service_plans (id uuid primary key default gen_random_uuid(), service_id uuid not null references public.services(id) on delete cascade, label text not null, price numeric(12,2) not null);
create index on public.service_plans (service_id);
create table public.service_requests (id uuid primary key default gen_random_uuid(), telegram_id bigint not null, plan_id uuid not null references public.service_plans(id), input_id text not null, amount numeric(12,2) not null, status text not null default 'pending', created_at timestamptz not null default now());
create index on public.service_requests (telegram_id, created_at desc);
create table public.tickets (id text primary key, telegram_id bigint not null, status text not null default 'open', created_at timestamptz not null default now());
create index on public.tickets (telegram_id);
create table public.ticket_messages (id uuid primary key default gen_random_uuid(), ticket_id text not null references public.tickets(id) on delete cascade, from_admin boolean not null default false, text text not null, created_at timestamptz not null default now());
create index on public.ticket_messages (ticket_id);
create table public.settings (
  id int primary key default 1 check (id = 1),
  shop_name text not null default 'KeyVault Shop',
  upi_id text not null default 'yourname@upi',
  admin_chat_id bigint,
  admin_username text not null default 'admin',
  referral_pct numeric(5,2) not null default 1,
  reseller_min_deposit numeric(12,2) not null default 250,
  top_buyer_prize numeric(12,2) not null default 10,
  video_file_id text
);
insert into public.settings (id) values (1);

do $$ declare t text; begin
  foreach t in array array['bot_users','telegram_updates','categories','products','plans','keys','orders','deposits','referral_earnings','spins','coupons','services','service_plans','service_requests','tickets','ticket_messages','settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- Atomic purchase
create or replace function public.buy_plan(p_user bigint, p_plan uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user bot_users; v_plan plans; v_price numeric; v_key keys; v_order uuid; v_pct numeric; v_comm numeric;
begin
  select * into v_user from bot_users where telegram_id = p_user for update;
  select * into v_plan from plans where id = p_plan;
  if v_plan.id is null then return jsonb_build_object('ok',false,'error','not_found'); end if;
  v_price := case when v_user.is_reseller and v_plan.reseller_price is not null then v_plan.reseller_price else v_plan.price end;
  if v_user.balance < v_price then return jsonb_build_object('ok',false,'error','balance','price',v_price,'balance',v_user.balance); end if;
  select * into v_key from keys where plan_id = p_plan and not is_sold order by created_at limit 1 for update skip locked;
  if v_key.id is null then return jsonb_build_object('ok',false,'error','stock'); end if;
  update keys set is_sold = true, sold_to = p_user, sold_at = now() where id = v_key.id;
  update bot_users set balance = balance - v_price where telegram_id = p_user;
  insert into orders (telegram_id, plan_id, key_id, amount) values (p_user, p_plan, v_key.id, v_price) returning id into v_order;
  if v_user.referred_by is not null then
    select referral_pct into v_pct from settings where id = 1;
    v_comm := round(v_price * v_pct / 100, 2);
    if v_comm > 0 then
      update bot_users set ref_balance = ref_balance + v_comm where telegram_id = v_user.referred_by;
      insert into referral_earnings (referrer_id, order_id, amount) values (v_user.referred_by, v_order, v_comm);
    end if;
  end if;
  return jsonb_build_object('ok',true,'key',v_key.key_text,'price',v_price,'balance',v_user.balance - v_price);
end $$;

create or replace function public.buy_service(p_user bigint, p_plan uuid, p_input text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user bot_users; v_plan service_plans; v_req uuid;
begin
  select * into v_user from bot_users where telegram_id = p_user for update;
  select * into v_plan from service_plans where id = p_plan;
  if v_plan.id is null then return jsonb_build_object('ok',false,'error','not_found'); end if;
  if v_user.balance < v_plan.price then return jsonb_build_object('ok',false,'error','balance'); end if;
  update bot_users set balance = balance - v_plan.price where telegram_id = p_user;
  insert into service_requests (telegram_id, plan_id, input_id, amount) values (p_user, p_plan, p_input, v_plan.price) returning id into v_req;
  return jsonb_build_object('ok',true,'id',v_req);
end $$;

create or replace function public.approve_deposit(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_dep deposits; v_total numeric; v_min numeric;
begin
  select * into v_dep from deposits where id = p_id for update;
  if v_dep.id is null or v_dep.status <> 'pending' then return jsonb_build_object('ok',false); end if;
  update deposits set status = 'approved' where id = p_id;
  update bot_users set balance = balance + v_dep.amount where telegram_id = v_dep.telegram_id;
  select coalesce(sum(amount),0) into v_total from deposits where telegram_id = v_dep.telegram_id and status = 'approved';
  select reseller_min_deposit into v_min from settings where id = 1;
  if v_total >= v_min then update bot_users set is_reseller = true where telegram_id = v_dep.telegram_id; end if;
  return jsonb_build_object('ok',true,'telegram_id',v_dep.telegram_id,'amount',v_dep.amount);
end $$;

create or replace function public.do_spin(p_user bigint, p_day date, p_type text, p_value numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  insert into spins (telegram_id, spin_date, prize_type, prize_value) values (p_user, p_day, p_type, p_value);
  if p_type = 'balance' then update bot_users set balance = balance + p_value where telegram_id = p_user; end if;
  return jsonb_build_object('ok',true);
exception when unique_violation then return jsonb_build_object('ok',false);
end $$;

create or replace function public.set_service_status(p_id uuid, p_status text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v service_requests;
begin
  select * into v from service_requests where id = p_id for update;
  if v.id is null or v.status in ('done','failed') then return jsonb_build_object('ok',false); end if;
  update service_requests set status = p_status where id = p_id;
  if p_status = 'failed' then update bot_users set balance = balance + v.amount where telegram_id = v.telegram_id; end if;
  return jsonb_build_object('ok',true,'telegram_id',v.telegram_id);
end $$;

revoke execute on function public.buy_plan, public.buy_service, public.approve_deposit, public.do_spin, public.set_service_status from public, anon, authenticated;
grant execute on function public.buy_plan, public.buy_service, public.approve_deposit, public.do_spin, public.set_service_status to service_role;

-- Sample catalog
with c as (insert into public.categories (name, emoji, sort) values ('Windows Keys','🛒',1),('Office Keys','🛒',2),('Apple Gift Cards','🍎',3),('PC Software','💻',4),('Game Top-ups','📁',5) returning id, name)
insert into public.products (category_id, name) select c.id, p.n from c join (values ('Windows Keys','WINDOWS 11 PRO'),('Windows Keys','WINDOWS 10 HOME'),('Office Keys','OFFICE 2021 PRO'),('Office Keys','MICROSOFT 365'),('Apple Gift Cards','APPLE GIFT CARD'),('PC Software','ANTIVIRUS PRO'),('PC Software','VPN PREMIUM'),('Game Top-ups','GAME CREDITS')) p(c,n) on p.c = c.name;
insert into public.plans (product_id, label, price, reseller_price, sort)
select pr.id, v.l, v.p, round(v.p*0.85,2), v.s from public.products pr cross join (values ('5 Hours',6.50,1),('12 Hours',13.00,2),('1 Day',19.50,3),('7 Days',52.00,4),('14 Days',71.50,5),('30 Days',97.50,6)) v(l,p,s) where pr.name = 'VPN PREMIUM';
insert into public.plans (product_id, label, price, reseller_price, sort)
select pr.id, '1 Key', 99.00, 85.00, 1 from public.products pr where pr.name <> 'VPN PREMIUM';
insert into public.keys (plan_id, key_text) select pl.id, 'DEMO-' || upper(substr(md5(random()::text || pl.id::text || g::text),1,12)) from public.plans pl cross join generate_series(1,3) g;
with s as (insert into public.services (name, sort) values ('Game Account Top-up (India)',1),('Game Account Top-up (All Countries)',2) returning id)
insert into public.service_plans (service_id, label, price) select id, '1 Request', 84.50 from s;


-- ───────────── part 2: admin helpers ─────────────

alter table public.settings
  add column upi_qr_url text,
  add column spin_odds jsonb not null default '{"balance_pct":20,"coupon_pct":15,"balance_min":1,"balance_max":10,"coupon_min":5,"coupon_max":15}'::jsonb;

create unique index deposits_utr_key on public.deposits (utr);

create type public.app_role as enum ('admin', 'user');
create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  role public.app_role not null,
  unique (user_id, role)
);
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;
alter table public.user_roles enable row level security;
create policy "Users read own roles" on public.user_roles for select to authenticated using (user_id = (select auth.uid()));

create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role)
$$;
revoke execute on function public.has_role(uuid, public.app_role) from public, anon;
grant execute on function public.has_role(uuid, public.app_role) to authenticated, service_role;

create or replace function public.claim_first_admin()
returns boolean language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return false; end if;
  perform pg_advisory_xact_lock(hashtext('claim_first_admin'));
  if exists (select 1 from user_roles where role = 'admin') then
    return exists (select 1 from user_roles where user_id = v_uid and role = 'admin');
  end if;
  insert into user_roles (user_id, role) values (v_uid, 'admin');
  return true;
end $$;
revoke execute on function public.claim_first_admin() from public, anon;
grant execute on function public.claim_first_admin() to authenticated, service_role;

create or replace function public.reject_deposit(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_dep deposits;
begin
  select * into v_dep from deposits where id = p_id for update;
  if v_dep.id is null or v_dep.status <> 'pending' then return jsonb_build_object('ok',false); end if;
  update deposits set status = 'rejected' where id = p_id;
  return jsonb_build_object('ok',true,'telegram_id',v_dep.telegram_id,'amount',v_dep.amount);
end $$;

create or replace function public.adjust_balance(p_user bigint, p_delta numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_bal numeric;
begin
  select balance into v_bal from bot_users where telegram_id = p_user for update;
  if v_bal is null then return jsonb_build_object('ok',false,'error','not_found'); end if;
  if v_bal + p_delta < 0 then return jsonb_build_object('ok',false,'error','negative'); end if;
  update bot_users set balance = balance + p_delta where telegram_id = p_user;
  return jsonb_build_object('ok',true,'balance',v_bal + p_delta);
end $$;

-- Atomic purchase; applies the buyer's best unused coupon.
create or replace function public.buy_plan(p_user bigint, p_plan uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user bot_users; v_plan plans; v_price numeric; v_key keys; v_order uuid; v_pct numeric; v_comm numeric; v_coupon coupons;
begin
  select * into v_user from bot_users where telegram_id = p_user for update;
  if v_user.telegram_id is null then return jsonb_build_object('ok',false,'error','not_found'); end if;
  select * into v_plan from plans where id = p_plan;
  if v_plan.id is null then return jsonb_build_object('ok',false,'error','not_found'); end if;
  v_price := case when v_user.is_reseller and v_plan.reseller_price is not null then v_plan.reseller_price else v_plan.price end;
  select * into v_coupon from coupons where telegram_id = p_user and not used order by percent desc, created_at limit 1 for update;
  if v_coupon.code is not null then v_price := round(v_price * (100 - least(greatest(v_coupon.percent,0),100)) / 100, 2); end if;
  if v_user.balance < v_price then return jsonb_build_object('ok',false,'error','balance','price',v_price,'balance',v_user.balance); end if;
  select * into v_key from keys where plan_id = p_plan and not is_sold order by created_at limit 1 for update skip locked;
  if v_key.id is null then return jsonb_build_object('ok',false,'error','stock'); end if;
  update keys set is_sold = true, sold_to = p_user, sold_at = now() where id = v_key.id;
  update bot_users set balance = balance - v_price where telegram_id = p_user;
  if v_coupon.code is not null then update coupons set used = true where code = v_coupon.code; end if;
  insert into orders (telegram_id, plan_id, key_id, amount) values (p_user, p_plan, v_key.id, v_price) returning id into v_order;
  if v_user.referred_by is not null then
    select referral_pct into v_pct from settings where id = 1;
    v_comm := round(v_price * v_pct / 100, 2);
    if v_comm > 0 then
      update bot_users set ref_balance = ref_balance + v_comm where telegram_id = v_user.referred_by;
      insert into referral_earnings (referrer_id, order_id, amount) values (v_user.referred_by, v_order, v_comm);
    end if;
  end if;
  return jsonb_build_object('ok',true,'key',v_key.key_text,'price',v_price,'balance',v_user.balance - v_price,'coupon',v_coupon.code);
end $$;

create or replace function public.user_stats(p_user bigint)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'orders', (select count(*) from orders where telegram_id = p_user),
    'spent', (select coalesce(sum(amount),0) from orders where telegram_id = p_user),
    'deposits', (select count(*) from deposits where telegram_id = p_user and status = 'approved'),
    'deposited', (select coalesce(sum(amount),0) from deposits where telegram_id = p_user and status = 'approved'),
    'referrals', (select count(*) from bot_users where referred_by = p_user),
    'earned', (select coalesce(sum(amount),0) from referral_earnings where referrer_id = p_user))
$$;

create or replace function public.top_buyers(p_from timestamptz, p_user bigint)
returns jsonb language sql stable set search_path = public as $$
  with r as (
    select o.telegram_id, sum(o.amount) as spent, rank() over (order by sum(o.amount) desc) as rnk
    from orders o where o.created_at >= p_from group by o.telegram_id)
  select jsonb_build_object(
    'top', coalesce((select jsonb_agg(jsonb_build_object('rank', t.rnk, 'name', u.first_name, 'spent', t.spent) order by t.rnk, t.telegram_id)
      from (select * from r order by rnk, telegram_id limit 10) t join bot_users u on u.telegram_id = t.telegram_id), '[]'::jsonb),
    'me', (select jsonb_build_object('rank', rnk, 'spent', spent) from r where telegram_id = p_user))
$$;

create or replace function public.plan_stock(p_product uuid default null)
returns table (plan_id uuid, stock bigint) language sql stable set search_path = public as $$
  select pl.id, count(k.id) filter (where not k.is_sold)
  from plans pl left join keys k on k.plan_id = pl.id
  where p_product is null or pl.product_id = p_product
  group by pl.id
$$;

create or replace function public.shop_overview(p_day_start timestamptz, p_month_start timestamptz)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'users', (select count(*) from bot_users),
    'resellers', (select count(*) from bot_users where is_reseller),
    'orders_today', (select count(*) from orders where created_at >= p_day_start),
    'sales_today', (select coalesce(sum(amount),0) from orders where created_at >= p_day_start),
    'orders_month', (select count(*) from orders where created_at >= p_month_start),
    'sales_month', (select coalesce(sum(amount),0) from orders where created_at >= p_month_start),
    'pending_deposits', (select count(*) from deposits where status = 'pending'),
    'open_tickets', (select count(*) from tickets where status = 'open'),
    'pending_requests', (select count(*) from service_requests where status in ('pending','processing')),
    'keys_in_stock', (select count(*) from keys where not is_sold))
$$;

revoke execute on function public.reject_deposit(uuid), public.adjust_balance(bigint, numeric), public.user_stats(bigint), public.top_buyers(timestamptz, bigint), public.plan_stock(uuid), public.shop_overview(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.reject_deposit(uuid), public.adjust_balance(bigint, numeric), public.user_stats(bigint), public.top_buyers(timestamptz, bigint), public.plan_stock(uuid), public.shop_overview(timestamptz, timestamptz) to service_role;
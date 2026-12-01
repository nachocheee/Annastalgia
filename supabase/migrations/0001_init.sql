-- Annastalgia backend schema.
-- Security model:
--   * Row Level Security is ON for every table.
--   * The public (anon) role can read ONLY published products and site settings.
--   * Customer data (commissions, orders, email log) is readable only by an
--     admin who is signed in WITH two-factor (aal2).
--   * All writes that involve customer data go through Edge Functions using
--     the service role; the browser never writes those tables directly.


-- ---------- admins ----------
create table public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.admins a where a.user_id = (select auth.uid()))
     and coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2';
$$;

-- ---------- products ----------
create table public.products (
  id text primary key check (id ~ '^[a-z0-9-]{1,60}$'),
  title text not null check (char_length(title) between 1 and 120),
  category text not null default 'Other' check (char_length(category) <= 40),
  price_cents integer not null check (price_cents >= 0),
  image text not null default '' check (char_length(image) <= 200),
  alt text not null default '' check (char_length(alt) <= 200),
  description text not null default '' check (char_length(description) <= 2000),
  details text not null default '' check (char_length(details) <= 200),
  status text not null default 'available' check (status in ('available', 'sold', 'hidden')),
  featured boolean not null default false,
  one_of_a_kind boolean not null default true,
  stripe_link text not null default '' check (char_length(stripe_link) <= 300),
  stripe_payment_link_id text not null default '' check (char_length(stripe_payment_link_id) <= 100),
  paypal_link text not null default '' check (char_length(paypal_link) <= 300),
  paypal_item_name text not null default '' check (char_length(paypal_item_name) <= 127),
  sort integer not null default 100,
  created_at timestamptz not null default now()
);

-- ---------- site settings (single row) ----------
create table public.site_settings (
  id boolean primary key default true check (id),
  commissions_open boolean not null default true,
  open_notice text not null default 'Commissions are open! Tell me about your idea below.' check (char_length(open_notice) <= 600),
  closed_notice text not null default 'Commissions are closed right now. Please check back soon.' check (char_length(closed_notice) <= 600),
  announcement_show boolean not null default false,
  announcement_text text not null default '' check (char_length(announcement_text) <= 200)
);
insert into public.site_settings (id) values (true);

-- ---------- commissions ----------
create table public.commissions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  name text not null check (char_length(name) between 1 and 80),
  email text not null check (char_length(email) between 3 and 254),
  kind text not null check (char_length(kind) <= 40),
  budget text not null default '' check (char_length(budget) <= 40),
  details text not null check (char_length(details) <= 3000),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  stage integer not null default 0 check (stage between 0 and 4),
  quote_cents integer check (quote_cents is null or quote_cents >= 0),
  public_note text not null default '' check (char_length(public_note) <= 1000),
  decided_at timestamptz,
  code_hash text not null unique
);
create index commissions_created_idx on public.commissions (created_at desc);

-- ---------- orders ----------
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  source text not null check (source in ('stripe', 'paypal', 'manual')),
  external_id text unique,
  product_id text references public.products (id) on delete set null,
  title text not null check (char_length(title) <= 200),
  amount_cents integer not null default 0 check (amount_cents >= 0),
  currency text not null default 'usd' check (char_length(currency) <= 8),
  customer_name text not null default '' check (char_length(customer_name) <= 200),
  customer_email text not null default '' check (char_length(customer_email) <= 254),
  shipping jsonb not null default '{}'::jsonb,
  stage integer not null default 0 check (stage between 0 and 3),
  public_note text not null default '' check (char_length(public_note) <= 1000),
  shipping_link text not null default '' check (char_length(shipping_link) <= 500),
  needs_attention boolean not null default false,
  attention_reason text not null default '',
  code_hash text not null unique
);
create index orders_created_idx on public.orders (created_at desc);

-- ---------- service tables ----------
create table public.email_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  to_email text not null,
  subject text not null,
  kind text not null,
  ok boolean not null,
  error text not null default ''
);
create index email_log_created_idx on public.email_log (created_at desc);

create table public.webhook_events (
  id text primary key,
  source text not null,
  received_at timestamptz not null default now()
);

create table public.rate_limits (
  key text primary key,
  window_start timestamptz not null default now(),
  count integer not null default 0
);

-- Fixed-window rate limiter. Returns true while the caller is under the limit.
create or replace function public.hit_rate_limit(p_key text, p_max integer, p_window_seconds integer)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  insert into public.rate_limits as r (key, window_start, count)
  values (p_key, now(), 1)
  on conflict (key) do update set
    count = case when r.window_start < now() - make_interval(secs => p_window_seconds) then 1 else r.count + 1 end,
    window_start = case when r.window_start < now() - make_interval(secs => p_window_seconds) then now() else r.window_start end
  returning r.count into v_count;
  return v_count <= p_max;
end;
$$;

-- Marks a one-of-a-kind product sold. Returns false if it was already sold (double sale).
create or replace function public.claim_product(p_id text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_one boolean;
  v_status text;
begin
  select one_of_a_kind, status into v_one, v_status from public.products where id = p_id for update;
  if not found then return true; end if;
  if not v_one then return true; end if;
  if v_status = 'sold' then return false; end if;
  update public.products set status = 'sold' where id = p_id;
  return true;
end;
$$;

-- ---------- privileges ----------
revoke all on function public.hit_rate_limit(text, integer, integer) from public, anon, authenticated;
revoke all on function public.claim_product(text) from public, anon, authenticated;
grant execute on function public.hit_rate_limit(text, integer, integer) to service_role;
grant execute on function public.claim_product(text) to service_role;
grant execute on function public.is_admin() to anon, authenticated;

revoke all on public.admins, public.commissions, public.orders, public.email_log,
  public.webhook_events, public.rate_limits, public.products, public.site_settings
  from anon, authenticated;
grant select on public.products, public.site_settings to anon, authenticated;
grant insert, update, delete on public.products to authenticated;
grant update on public.site_settings to authenticated;
grant select on public.commissions, public.orders, public.email_log to authenticated;

-- ---------- row level security ----------
alter table public.admins enable row level security;
alter table public.products enable row level security;
alter table public.site_settings enable row level security;
alter table public.commissions enable row level security;
alter table public.orders enable row level security;
alter table public.email_log enable row level security;
alter table public.webhook_events enable row level security;
alter table public.rate_limits enable row level security;

create policy "public reads published products" on public.products
  for select to anon, authenticated using (status <> 'hidden' or (select public.is_admin()));
create policy "admin inserts products" on public.products
  for insert to authenticated with check ((select public.is_admin()));
create policy "admin updates products" on public.products
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "admin deletes products" on public.products
  for delete to authenticated using ((select public.is_admin()));

create policy "public reads settings" on public.site_settings
  for select to anon, authenticated using (true);
create policy "admin updates settings" on public.site_settings
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

create policy "admin reads commissions" on public.commissions
  for select to authenticated using ((select public.is_admin()));
create policy "admin reads orders" on public.orders
  for select to authenticated using ((select public.is_admin()));
create policy "admin reads email log" on public.email_log
  for select to authenticated using ((select public.is_admin()));

-- admins, webhook_events and rate_limits have NO policies: only the service role can touch them.

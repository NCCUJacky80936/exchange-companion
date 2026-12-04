-- Delivery-only data stays out of notebook exports, shared plans, and the Concierge handoff.
create table public.telegram_itinerary_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  settings jsonb not null default '{}' check (
    jsonb_typeof(settings) = 'object' and octet_length(settings::text) <= 262144
  )
);

create table public.telegram_itinerary_deliveries (
  user_id uuid not null references auth.users(id) on delete cascade,
  delivery_key text not null check (length(delivery_key) = 64),
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key (user_id, delivery_key)
);

alter table public.telegram_itinerary_settings enable row level security;
alter table public.telegram_itinerary_deliveries enable row level security;
revoke all on public.telegram_itinerary_settings, public.telegram_itinerary_deliveries from public, anon, authenticated;
grant select, insert, update, delete on public.telegram_itinerary_settings, public.telegram_itinerary_deliveries to service_role;

create table public.telegram_itinerary_email_actions (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null check (length(id) between 1 and 100),
  action jsonb not null check (jsonb_typeof(action) = 'object' and octet_length(action::text) <= 8192),
  primary key (user_id, id)
);

alter table public.telegram_itinerary_email_actions enable row level security;
revoke all on public.telegram_itinerary_email_actions from public, anon, authenticated;
grant select, insert, update, delete on public.telegram_itinerary_email_actions to service_role;

create table public.telegram_itinerary_tick_guard (
  id boolean primary key default true check (id),
  token_hash text not null check (length(token_hash) = 64)
);

alter table public.telegram_itinerary_tick_guard enable row level security;
revoke all on public.telegram_itinerary_tick_guard from public, anon, authenticated;
grant select on public.telegram_itinerary_tick_guard to service_role;

create function public.set_telegram_itinerary_enabled(requested_user uuid, enabled boolean)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.telegram_itinerary_settings as existing (user_id, settings)
    values (requested_user, jsonb_build_object('enabled', enabled))
  on conflict (user_id) do update
    set settings = existing.settings || excluded.settings;
$$;

revoke all on function public.set_telegram_itinerary_enabled(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_telegram_itinerary_enabled(uuid, boolean) to service_role;

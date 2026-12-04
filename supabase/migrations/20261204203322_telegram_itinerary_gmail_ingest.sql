create table public.telegram_itinerary_gmail_credentials (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token_hash text not null unique check (length(token_hash) = 64)
);

alter table public.telegram_itinerary_gmail_credentials enable row level security;
revoke all on public.telegram_itinerary_gmail_credentials from public, anon, authenticated;
grant select on public.telegram_itinerary_gmail_credentials to service_role;

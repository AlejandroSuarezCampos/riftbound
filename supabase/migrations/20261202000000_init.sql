-- Riftvault schema: colección, mazos, historial de valor y caché de precios por idioma.

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.collection_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  card_id text not null,
  qty integer not null default 1 check (qty >= 0),
  foil boolean not null default false,
  lang text not null default 'en',
  condition text not null default 'NM',
  location text not null default '',
  notes text not null default '',
  purchase_price numeric(10, 2),
  price_override numeric(10, 2),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists collection_items_user_idx on public.collection_items (user_id);

create table if not exists public.decks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  description text not null default '',
  legend text,
  champion text,
  cards jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists decks_user_idx on public.decks (user_id);

create table if not exists public.value_snapshots (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  day date not null,
  value numeric(12, 2) not null,
  cards integer not null default 0,
  primary key (user_id, day)
);

-- Precio mínimo en Cardmarket por producto + idioma + foil (lo rellena la edge function)
create table if not exists public.price_cache (
  cm_id integer not null,
  lang text not null,
  foil boolean not null,
  price numeric(10, 2),
  offers integer not null default 0,
  fetched_at timestamptz not null default now(),
  primary key (cm_id, lang, foil)
);

alter table public.profiles enable row level security;
alter table public.collection_items enable row level security;
alter table public.decks enable row level security;
alter table public.value_snapshots enable row level security;
alter table public.price_cache enable row level security;

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles for all using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "own items" on public.collection_items;
create policy "own items" on public.collection_items for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "own decks" on public.decks;
create policy "own decks" on public.decks for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "own snapshots" on public.value_snapshots;
create policy "own snapshots" on public.value_snapshots for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Los precios son datos públicos de mercado: cualquier usuario autenticado puede leerlos.
drop policy if exists "read prices" on public.price_cache;
create policy "read prices" on public.price_cache for select to authenticated using (true);

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists collection_items_touch on public.collection_items;
create trigger collection_items_touch before update on public.collection_items
  for each row execute function public.touch_updated_at();
drop trigger if exists decks_touch on public.decks;
create trigger decks_touch before update on public.decks
  for each row execute function public.touch_updated_at();

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Permisos de la API de datos. Los proyectos nuevos de Supabase no los conceden
-- automáticamente; las políticas RLS de arriba limitan cada fila a su dueño.
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.profiles, public.collection_items, public.decks, public.value_snapshots to authenticated;
grant select on public.price_cache to authenticated;
grant all on public.price_cache to service_role;

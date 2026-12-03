-- Riftvault Play: mesas virtuales multijugador.
--
-- Migración ADITIVA: solo crea tablas, funciones y políticas nuevas con el prefijo game_.
-- No modifica ni borra nada de las tablas existentes (colección, mazos, precios…).
--
-- Principios:
--  * PostgreSQL es la fuente de verdad. Los clientes NO tienen permisos sobre las tablas game_*:
--    solo pueden ejecutar las funciones RPC públicas, que validan auth.uid(), la pertenencia a la sala
--    y la propiedad de cada carta.
--  * Mesa manual: el servidor valida permisos, zonas e integridad, pero NO aplica reglas de Riftbound
--    (ni costes, ni combate, ni puntuación, ni turnos, ni ganadores).
--  * Privacidad: la identidad (card_id) de una carta solo se envía a quien tiene derecho a verla.
--    Las cartas ocultas de zonas privadas (mano, mazo…) nunca se envían a otros jugadores, ni
--    siquiera su id. Cuando una carta deja de ser visible para alguien (boca abajo, a la mano, al
--    mazo, al barajar) recibe un id nuevo para que no se pueda rastrear.
--  * Realtime: la base de datos emite los cambios con realtime.send() a un canal privado por jugador
--    (game:<sala>:<usuario>) con la vista ya filtrada para ese jugador. El canal de la sala
--    (game:<sala>) solo lleva avisos sin datos y la presencia.

-- ============================================================== tablas

-- Zonas de cada juego. scope: 'player' (cada jugador tiene la suya) o 'shared' (centro de la mesa).
-- visibility: 'public' (boca arriba para todos), 'owner' (solo su dueño), 'hidden' (nadie; p. ej. el mazo).
create table if not exists public.game_zone_defs (
  game_kind text not null,
  zone text not null,
  scope text not null check (scope in ('player', 'shared')),
  visibility text not null check (visibility in ('public', 'owner', 'hidden')),
  ordered boolean not null default false,
  label text not null,
  sort smallint not null default 0,
  primary key (game_kind, zone)
);

-- Dónde se coloca cada sección del mazo al empezar (configuración de la mesa, no reglas).
create table if not exists public.game_setup_map (
  game_kind text not null,
  deck_section text not null check (deck_section in ('legend', 'champion', 'main', 'rune', 'battlefield', 'side')),
  zone text not null,
  face_up boolean not null default false,
  shuffle boolean not null default false,
  primary key (game_kind, deck_section),
  foreign key (game_kind, zone) references public.game_zone_defs (game_kind, zone)
);

create table if not exists public.game_rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  host_id uuid not null references auth.users (id) on delete cascade,
  game_kind text not null default 'riftbound',
  mode text not null check (mode in ('1v1', 'ffa', '2v2')),
  max_players smallint not null check (max_players between 2 and 4),
  field_slots smallint not null default 2 check (field_slots between 1 and 6),
  status text not null default 'lobby' check (status in ('lobby', 'playing', 'finished', 'closed')),
  version bigint not null default 0,
  lobby_version bigint not null default 0,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  ended_at timestamptz,
  last_activity_at timestamptz not null default now()
);
create index if not exists game_rooms_status_idx on public.game_rooms (status, last_activity_at);

create table if not exists public.game_players (
  room_id uuid not null references public.game_rooms (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  display_name text not null,
  seat smallint check (seat between 1 and 4),
  team smallint check (team in (1, 2)),
  status text not null default 'active' check (status in ('active', 'left', 'kicked')),
  ready boolean not null default false,
  has_deck boolean not null default false,
  counters jsonb not null default '{}'::jsonb,
  joined_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (room_id, user_id)
);
create unique index if not exists game_players_seat_uq on public.game_players (room_id, seat) where seat is not null and status <> 'kicked';
create index if not exists game_players_user_idx on public.game_players (user_id);

-- Copia inmutable del mazo elegido (privada: ningún cliente puede leerla).
create table if not exists public.game_decks (
  room_id uuid not null references public.game_rooms (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  source_deck_id uuid,
  name text not null,
  legend text,
  champion text,
  cards jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

-- Cartas de la partida. id opaco, generado y regenerado por el servidor.
create table if not exists public.game_cards (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.game_rooms (id) on delete cascade,
  owner_id uuid not null,
  card_id text not null,
  zone text not null,
  zone_owner uuid,
  slot smallint not null default 0,
  pos double precision not null default 0,
  face_up boolean not null default false,
  known_to uuid[] not null default '{}',
  tapped boolean not null default false,
  attached_to uuid,
  counters jsonb not null default '{}'::jsonb
);
create index if not exists game_cards_zone_idx on public.game_cards (room_id, zone_owner, zone, slot, pos);

create table if not exists public.game_actions (
  id bigserial primary key,
  room_id uuid not null references public.game_rooms (id) on delete cascade,
  version bigint not null,
  actor_id uuid not null,
  client_action_id uuid not null,
  type text not null,
  summary jsonb not null default '{}'::jsonb, -- público: nunca contiene cartas ocultas
  inverse jsonb,                              -- privado: estado anterior para deshacer
  reversible boolean not null default false,
  undone_by bigint,
  undo_of bigint,
  result jsonb,                               -- respuesta guardada para reintentos idempotentes
  created_at timestamptz not null default now(),
  unique (room_id, actor_id, client_action_id),
  unique (room_id, version)
);
create index if not exists game_actions_actor_idx on public.game_actions (actor_id, created_at);

-- Checkpoints del estado completo (solo servidor).
create table if not exists public.game_snapshots (
  room_id uuid not null references public.game_rooms (id) on delete cascade,
  version bigint not null,
  cards jsonb not null,
  players jsonb not null,
  created_at timestamptz not null default now(),
  primary key (room_id, version)
);

-- Intentos de entrar con código (límite contra fuerza bruta).
create table if not exists public.game_join_attempts (
  id bigserial primary key,
  user_id uuid not null,
  ok boolean not null,
  at timestamptz not null default now()
);
create index if not exists game_join_attempts_user_idx on public.game_join_attempts (user_id, at);

-- Ningún acceso directo desde la API: todo pasa por las funciones de abajo.
alter table public.game_zone_defs enable row level security;
alter table public.game_setup_map enable row level security;
alter table public.game_rooms enable row level security;
alter table public.game_players enable row level security;
alter table public.game_decks enable row level security;
alter table public.game_cards enable row level security;
alter table public.game_actions enable row level security;
alter table public.game_snapshots enable row level security;
alter table public.game_join_attempts enable row level security;

revoke all on public.game_zone_defs, public.game_setup_map, public.game_rooms, public.game_players, public.game_decks,
  public.game_cards, public.game_actions, public.game_snapshots, public.game_join_attempts from anon, authenticated;
revoke all on sequence public.game_actions_id_seq, public.game_join_attempts_id_seq from anon, authenticated;

-- Las definiciones de zonas son configuración pública.
grant select on public.game_zone_defs to authenticated;
drop policy if exists "read zone defs" on public.game_zone_defs;
create policy "read zone defs" on public.game_zone_defs for select to authenticated using (true);

-- ============================================================== configuración de Riftbound
-- Disposición de la mesa: qué zonas existen y quién ve su contenido. No codifica reglas de juego:
-- tamaños de mano, mulligan, robos iniciales, costes, etc. los gestionan los jugadores a mano.

insert into public.game_zone_defs (game_kind, zone, scope, visibility, ordered, label, sort) values
  ('riftbound', 'deck',        'player', 'hidden', true,  'Mazo', 10),
  ('riftbound', 'hand',        'player', 'owner',  false, 'Mano', 20),
  ('riftbound', 'legend',      'player', 'public', false, 'Leyenda', 30),
  ('riftbound', 'champion',    'player', 'public', false, 'Campeón', 40),
  ('riftbound', 'base',        'player', 'public', false, 'Base', 50),
  ('riftbound', 'rune_deck',   'player', 'hidden', true,  'Mazo de runas', 60),
  ('riftbound', 'runes',       'player', 'public', false, 'Runas', 70),
  ('riftbound', 'trash',       'player', 'public', false, 'Descarte', 80),
  ('riftbound', 'banish',      'player', 'public', false, 'Exilio', 90),
  ('riftbound', 'aux',         'player', 'public', false, 'Zona auxiliar', 100),
  ('riftbound', 'battlefields','player', 'owner',  false, 'Campos de batalla (reserva)', 110),
  ('riftbound', 'side',        'player', 'owner',  false, 'Banquillo', 120),
  ('riftbound', 'field',       'shared', 'public', false, 'Campo de batalla', 200)
on conflict (game_kind, zone) do update
  set scope = excluded.scope, visibility = excluded.visibility, ordered = excluded.ordered, label = excluded.label, sort = excluded.sort;

insert into public.game_setup_map (game_kind, deck_section, zone, face_up, shuffle) values
  ('riftbound', 'legend', 'legend', true, false),
  ('riftbound', 'champion', 'champion', true, false),
  ('riftbound', 'main', 'deck', false, true),
  ('riftbound', 'rune', 'rune_deck', false, true),
  ('riftbound', 'battlefield', 'battlefields', false, false),
  ('riftbound', 'side', 'side', false, false)
on conflict (game_kind, deck_section) do update
  set zone = excluded.zone, face_up = excluded.face_up, shuffle = excluded.shuffle;

-- ============================================================== utilidades internas

create or replace function public._game_fail(p_code text) returns void
language plpgsql set search_path = '' as $$
begin
  raise exception using errcode = 'P0001', message = 'game:' || p_code;
end $$;

create or replace function public._game_uid() returns uuid
language plpgsql stable set search_path = '' as $$
declare u uuid := auth.uid();
begin
  if u is null then perform public._game_fail('not_authenticated'); end if;
  return u;
end $$;

-- Código de invitación: 8 caracteres de un alfabeto de 32 sin caracteres ambiguos (40 bits de
-- entropía), a partir de gen_random_uuid() (generador criptográfico). 256 es múltiplo de 32: sin sesgo.
create or replace function public._game_new_code() returns text
language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  b bytea;
  idx int[] := array[0, 1, 2, 3, 4, 5, 9, 10]; -- bytes totalmente aleatorios de un UUID v4
  out text := '';
  i int;
begin
  b := uuid_send(gen_random_uuid());
  foreach i in array idx loop
    out := out || substr(alphabet, (get_byte(b, i) % 32) + 1, 1);
  end loop;
  return out;
end $$;

create or replace function public._game_norm_code(p text) returns text
language sql immutable set search_path = '' as $$
  select upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g'))
$$;

-- Cierra salas abandonadas. No borra datos: las marca como cerradas.
create or replace function public._game_cleanup() returns void
language plpgsql set search_path = '' as $$
begin
  update public.game_rooms set status = 'closed', ended_at = coalesce(ended_at, now())
   where (status = 'lobby' and last_activity_at < now() - interval '24 hours')
      or (status = 'playing' and last_activity_at < now() - interval '14 days')
      or (status = 'finished' and last_activity_at < now() - interval '3 days');
  delete from public.game_join_attempts where at < now() - interval '1 day';
end $$;

create or replace function public._game_room_for_update(p_room uuid) returns public.game_rooms
language plpgsql set search_path = '' as $$
declare r public.game_rooms;
begin
  select * into r from public.game_rooms where id = p_room for update;
  if not found then perform public._game_fail('room_not_found'); end if;
  return r;
end $$;

create or replace function public._game_require_member(p_room uuid, p_user uuid) returns public.game_players
language plpgsql stable set search_path = '' as $$
declare p public.game_players;
begin
  select * into p from public.game_players where room_id = p_room and user_id = p_user and status = 'active';
  if not found then perform public._game_fail('not_member'); end if;
  return p;
end $$;

create or replace function public._game_display_name(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select left(coalesce(nullif(trim(pr.display_name), ''), 'Jugador'), 40)
    from (select 1) x left join public.profiles pr on pr.id = p_user
$$;

-- Aviso sin datos en el canal de la sala: "algo cambió en el lobby".
create or replace function public._game_emit_lobby(p_room uuid) returns void
language plpgsql set search_path = '' as $$
declare v bigint;
begin
  update public.game_rooms set lobby_version = lobby_version + 1, last_activity_at = now() where id = p_room
    returning lobby_version into v;
  perform realtime.send(jsonb_build_object('lv', v), 'lobby', 'game:' || p_room::text, true);
end $$;

-- ============================================================== vistas filtradas por jugador

create or replace function public._game_zone_vis(p_kind text, p_zone text) returns text
language sql stable set search_path = '' as $$
  select visibility from public.game_zone_defs where game_kind = p_kind and zone = p_zone
$$;

-- Una carta tal como la ve p_viewer. null si no debe enviarse en absoluto.
create or replace function public._game_card_json(c public.game_cards, p_vis text, p_viewer uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare visible boolean := c.face_up or p_viewer = any (c.known_to);
begin
  if not visible and p_vis <> 'public' then
    return null; -- carta oculta en zona privada: ni id ni posición
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'id', c.id,
    'c', case when visible then c.card_id end,
    'own', c.owner_id,
    'p', c.pos,
    's', c.slot,
    'f', c.face_up,
    'k', case when visible and not c.face_up then true end, -- la conoce aunque esté boca abajo
    't', c.tapped,
    'a', c.attached_to,
    'n', case when c.counters <> '{}'::jsonb then c.counters end
  ));
end $$;

-- Contenido de una zona para un jugador: cartas visibles (o boca abajo en zona pública) y el total.
create or replace function public._game_zone_json(p_room uuid, p_kind text, p_owner uuid, p_zone text, p_viewer uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  vis text := public._game_zone_vis(p_kind, p_zone);
  cards jsonb;
  n int;
begin
  select count(*)::int, coalesce(jsonb_agg(j order by slot, pos) filter (where j is not null), '[]'::jsonb) into n, cards
    from (
      select c.slot, c.pos, public._game_card_json(c, vis, p_viewer) j
        from public.game_cards c
       where c.room_id = p_room and c.zone = p_zone and c.zone_owner is not distinct from p_owner
    ) x;
  return jsonb_build_object('o', p_owner, 'z', p_zone, 'n', n, 'cards', cards);
end $$;

-- Lista de zonas [(owner, zone)] → vistas para un jugador.
create or replace function public._game_zones_json(p_room uuid, p_kind text, p_zones jsonb, p_viewer uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(public._game_zone_json(p_room, p_kind, nullif(z ->> 'o', '')::uuid, z ->> 'z', p_viewer)), '[]'::jsonb)
    from (select distinct on (coalesce(e ->> 'o', ''), e ->> 'z') e as z from jsonb_array_elements(p_zones) e) d
$$;

create or replace function public._game_players_json(p_room uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'user_id', p.user_id, 'name', p.display_name, 'seat', p.seat, 'team', p.team, 'status', p.status,
      'ready', p.ready, 'has_deck', p.has_deck, 'counters', p.counters,
      'is_host', p.user_id = r.host_id) order by p.seat nulls last, p.joined_at), '[]'::jsonb)
    from public.game_players p join public.game_rooms r on r.id = p.room_id
   where p.room_id = p_room and p.status <> 'kicked'
$$;

-- Envía a cada jugador activo su vista de las zonas afectadas por una acción.
create or replace function public._game_emit_delta(p_room uuid, p_kind text, p_version bigint, p_zones jsonb, p_log jsonb, p_players boolean) returns void
language plpgsql set search_path = '' as $$
declare
  pl record;
  players jsonb := case when p_players then public._game_players_json(p_room) end;
begin
  for pl in select user_id from public.game_players where room_id = p_room and status = 'active' loop
    perform realtime.send(
      jsonb_strip_nulls(jsonb_build_object(
        'v', p_version,
        'zones', public._game_zones_json(p_room, p_kind, p_zones, pl.user_id),
        'log', p_log,
        'players', players)),
      'delta', 'game:' || p_room::text || ':' || pl.user_id::text, true);
  end loop;
end $$;

-- Reordena una zona: posiciones 0..n-1 (0 = arriba del mazo / izquierda).
create or replace function public._game_renumber(p_room uuid, p_owner uuid, p_zone text) returns void
language sql set search_path = '' as $$
  update public.game_cards c set pos = x.rn - 1
    from (select id, row_number() over (partition by slot order by pos, id) rn
            from public.game_cards
           where room_id = p_room and zone = p_zone and zone_owner is not distinct from p_owner) x
   where c.id = x.id and c.pos <> x.rn - 1
$$;

-- ============================================================== lobby

create or replace function public.game_create_room(p_mode text default '1v1', p_max_players int default null, p_field_slots int default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  maxp int;
  r public.game_rooms;
  tries int := 0;
begin
  perform public._game_cleanup();
  if p_mode not in ('1v1', 'ffa', '2v2') then perform public._game_fail('invalid_mode'); end if;
  maxp := case p_mode when '1v1' then 2 when '2v2' then 4 else coalesce(p_max_players, 4) end;
  if p_mode = 'ffa' and maxp not between 3 and 4 then perform public._game_fail('invalid_players'); end if;
  if (select count(*) from public.game_rooms where host_id = u and status in ('lobby', 'playing')) >= 3 then
    perform public._game_fail('too_many_rooms');
  end if;
  loop
    begin
      insert into public.game_rooms (code, host_id, mode, max_players, field_slots)
      values (public._game_new_code(), u, p_mode, maxp, coalesce(p_field_slots, case when maxp = 2 then 2 else maxp end))
      returning * into r;
      exit;
    exception when unique_violation then
      tries := tries + 1;
      if tries > 5 then perform public._game_fail('code_generation_failed'); end if;
    end;
  end loop;
  insert into public.game_players (room_id, user_id, display_name, seat, team)
  values (r.id, u, public._game_display_name(u), 1, case when p_mode = '2v2' then 1 end);
  return jsonb_build_object('id', r.id, 'code', r.code);
end $$;

create or replace function public.game_join_room(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  v_code text := public._game_norm_code(p_code);
  r public.game_rooms;
  p public.game_players;
  free_seat int;
  active int;
begin
  perform public._game_cleanup();
  -- Límite de intentos fallidos: 8 en 15 minutos por usuario.
  if (select count(*) from public.game_join_attempts where user_id = u and not ok and at > now() - interval '15 minutes') >= 8 then
    perform public._game_fail('too_many_attempts');
  end if;
  select * into r from public.game_rooms where game_rooms.code = v_code and status in ('lobby', 'playing') for update;
  if not found then
    insert into public.game_join_attempts (user_id, ok) values (u, false);
    return jsonb_build_object('error', 'room_not_found'); -- se devuelve (no excepción) para que el intento quede registrado
  end if;
  insert into public.game_join_attempts (user_id, ok) values (u, true);

  select * into p from public.game_players where room_id = r.id and user_id = u;
  if found and p.status = 'active' then
    return jsonb_build_object('id', r.id, 'code', r.code);
  end if;
  if found and p.status = 'kicked' then perform public._game_fail('kicked'); end if;

  if r.status = 'playing' then
    -- Solo vuelven quienes ya tenían asiento en la partida.
    if not found or p.seat is null then perform public._game_fail('game_in_progress'); end if;
    update public.game_players set status = 'active', updated_at = now() where room_id = r.id and user_id = u;
  else
    select count(*) into active from public.game_players where room_id = r.id and status = 'active';
    if active >= r.max_players then perform public._game_fail('room_full'); end if;
    select s into free_seat from generate_series(1, r.max_players) s
     where not exists (select 1 from public.game_players x where x.room_id = r.id and x.seat = s and x.status <> 'kicked')
     order by s limit 1;
    if free_seat is null then perform public._game_fail('room_full'); end if;
    insert into public.game_players (room_id, user_id, display_name, seat, team)
    values (r.id, u, public._game_display_name(u), free_seat, case when r.mode = '2v2' then case when free_seat % 2 = 1 then 1 else 2 end end)
    on conflict (room_id, user_id) do update
      set status = 'active', seat = excluded.seat, team = excluded.team, ready = false, updated_at = now();
  end if;
  perform public._game_emit_lobby(r.id);
  return jsonb_build_object('id', r.id, 'code', r.code);
end $$;

create or replace function public._game_pass_host(p_room uuid) returns void
language plpgsql set search_path = '' as $$
declare nxt uuid;
begin
  select user_id into nxt from public.game_players
   where room_id = p_room and status = 'active' order by seat nulls last, joined_at limit 1;
  if nxt is null then
    update public.game_rooms set status = 'closed', ended_at = now() where id = p_room;
  else
    update public.game_rooms set host_id = nxt where id = p_room;
  end if;
end $$;

create or replace function public.game_leave_room(p_room uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_room_for_update(p_room);
begin
  perform public._game_require_member(p_room, u);
  if r.status = 'lobby' then
    -- En el lobby se libera el asiento y la copia del mazo.
    update public.game_players set status = 'left', seat = null, team = null, ready = false, has_deck = false, updated_at = now()
     where room_id = p_room and user_id = u;
    delete from public.game_decks where room_id = p_room and user_id = u;
  else
    -- En partida se conserva el asiento y las cartas para poder volver.
    update public.game_players set status = 'left', updated_at = now() where room_id = p_room and user_id = u;
  end if;
  if r.host_id = u then perform public._game_pass_host(p_room); end if;
  perform public._game_emit_lobby(p_room);
end $$;

create or replace function public._game_require_host(r public.game_rooms, u uuid) returns void
language plpgsql set search_path = '' as $$
begin
  if r.host_id <> u then perform public._game_fail('not_host'); end if;
end $$;

create or replace function public.game_kick(p_room uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_room_for_update(p_room);
begin
  perform public._game_require_member(p_room, u);
  perform public._game_require_host(r, u);
  if p_user = u then perform public._game_fail('cannot_kick_self'); end if;
  update public.game_players set status = 'kicked', ready = false,
         seat = case when r.status = 'lobby' then null else seat end, updated_at = now()
   where room_id = p_room and user_id = p_user and status <> 'kicked';
  if not found then perform public._game_fail('player_not_found'); end if;
  if r.status = 'lobby' then delete from public.game_decks where room_id = p_room and user_id = p_user; end if;
  perform public._game_emit_lobby(p_room);
end $$;

create or replace function public.game_transfer_host(p_room uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_room_for_update(p_room);
begin
  perform public._game_require_member(p_room, u);
  perform public._game_require_host(r, u);
  perform public._game_require_member(p_room, p_user);
  update public.game_rooms set host_id = p_user where id = p_room;
  perform public._game_emit_lobby(p_room);
end $$;

create or replace function public.game_update_room(p_room uuid, p_mode text, p_max_players int default null, p_field_slots int default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_room_for_update(p_room);
  maxp int;
  active int;
begin
  perform public._game_require_member(p_room, u);
  perform public._game_require_host(r, u);
  if r.status <> 'lobby' then perform public._game_fail('not_in_lobby'); end if;
  if p_mode not in ('1v1', 'ffa', '2v2') then perform public._game_fail('invalid_mode'); end if;
  maxp := case p_mode when '1v1' then 2 when '2v2' then 4 else coalesce(p_max_players, 4) end;
  if p_mode = 'ffa' and maxp not between 3 and 4 then perform public._game_fail('invalid_players'); end if;
  if p_field_slots is not null and p_field_slots not between 1 and 6 then perform public._game_fail('invalid_slots'); end if;
  select count(*) into active from public.game_players where room_id = p_room and status = 'active';
  if active > maxp then perform public._game_fail('too_many_players'); end if;
  if exists (select 1 from public.game_players where room_id = p_room and status = 'active' and seat > maxp) then
    perform public._game_fail('seat_out_of_range');
  end if;
  update public.game_rooms set mode = p_mode, max_players = maxp,
         field_slots = coalesce(p_field_slots, field_slots) where id = p_room;
  update public.game_players set ready = false,
         team = case when p_mode = '2v2' then coalesce(team, case when seat % 2 = 1 then 1 else 2 end) end
   where room_id = p_room and status = 'active';
  perform public._game_emit_lobby(p_room);
end $$;

create or replace function public.game_set_seat(p_room uuid, p_seat int, p_user uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_room_for_update(p_room);
  target uuid := coalesce(p_user, u);
begin
  perform public._game_require_member(p_room, u);
  if target <> u then perform public._game_require_host(r, u); end if;
  perform public._game_require_member(p_room, target);
  if r.status <> 'lobby' then perform public._game_fail('not_in_lobby'); end if;
  if p_seat not between 1 and r.max_players then perform public._game_fail('invalid_seat'); end if;
  if exists (select 1 from public.game_players where room_id = p_room and seat = p_seat and status <> 'kicked' and user_id <> target) then
    perform public._game_fail('seat_taken');
  end if;
  update public.game_players set seat = p_seat, ready = false, updated_at = now() where room_id = p_room and user_id = target;
  perform public._game_emit_lobby(p_room);
end $$;

create or replace function public.game_set_team(p_room uuid, p_team int, p_user uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_room_for_update(p_room);
  target uuid := coalesce(p_user, u);
begin
  perform public._game_require_member(p_room, u);
  if target <> u then perform public._game_require_host(r, u); end if;
  perform public._game_require_member(p_room, target);
  if r.status <> 'lobby' then perform public._game_fail('not_in_lobby'); end if;
  if r.mode <> '2v2' then perform public._game_fail('teams_not_enabled'); end if;
  if p_team not in (1, 2) then perform public._game_fail('invalid_team'); end if;
  update public.game_players set team = p_team, ready = false, updated_at = now() where room_id = p_room and user_id = target;
  perform public._game_emit_lobby(p_room);
end $$;

-- Copia segura del mazo: solo el propietario puede elegir su mazo (se comprueba user_id = auth.uid()).
create or replace function public.game_select_deck(p_room uuid, p_deck uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_room_for_update(p_room);
  d public.decks;
  clean jsonb;
begin
  perform public._game_require_member(p_room, u);
  if r.status <> 'lobby' then perform public._game_fail('not_in_lobby'); end if;
  select * into d from public.decks where id = p_deck and user_id = u;
  if not found then perform public._game_fail('deck_not_found'); end if;
  -- Normaliza: solo card_id (texto), qty (1..99) y zone conocida. Es validación técnica, no de reglas.
  select coalesce(jsonb_agg(jsonb_build_object('card_id', e ->> 'card_id', 'qty', (e ->> 'qty')::int, 'zone', e ->> 'zone')), '[]'::jsonb)
    into clean
    from jsonb_array_elements(case when jsonb_typeof(d.cards) = 'array' then d.cards else '[]'::jsonb end) e
   where jsonb_typeof(e -> 'card_id') = 'string' and length(e ->> 'card_id') between 1 and 64
     and (e ->> 'zone') in ('main', 'rune', 'battlefield', 'side')
     and jsonb_typeof(e -> 'qty') = 'number' and (e ->> 'qty')::numeric between 1 and 99 and (e ->> 'qty')::numeric = floor((e ->> 'qty')::numeric);
  if jsonb_array_length(clean) = 0 and d.legend is null and d.champion is null then
    perform public._game_fail('deck_empty');
  end if;
  if (select coalesce(sum((e ->> 'qty')::int), 0) from jsonb_array_elements(clean) e) > 300 then
    perform public._game_fail('deck_too_large');
  end if;
  insert into public.game_decks (room_id, user_id, source_deck_id, name, legend, champion, cards)
  values (p_room, u, d.id, left(d.name, 80), d.legend, d.champion, clean)
  on conflict (room_id, user_id) do update
    set source_deck_id = excluded.source_deck_id, name = excluded.name, legend = excluded.legend,
        champion = excluded.champion, cards = excluded.cards, created_at = now();
  update public.game_players set has_deck = true, ready = false, updated_at = now() where room_id = p_room and user_id = u;
  perform public._game_emit_lobby(p_room);
end $$;

create or replace function public.game_set_ready(p_room uuid, p_ready boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_room_for_update(p_room);
  p public.game_players := public._game_require_member(p_room, u);
begin
  if r.status <> 'lobby' then perform public._game_fail('not_in_lobby'); end if;
  if p_ready and not p.has_deck then perform public._game_fail('deck_required'); end if;
  if p_ready and p.seat is null then perform public._game_fail('seat_required'); end if;
  update public.game_players set ready = p_ready, updated_at = now() where room_id = p_room and user_id = u;
  perform public._game_emit_lobby(p_room);
end $$;

-- Comprueba que la configuración permite empezar. Devuelve el primer problema o null.
create or replace function public._game_start_problem(r public.game_rooms) returns text
language plpgsql stable set search_path = '' as $$
declare
  n int;
begin
  select count(*) into n from public.game_players where room_id = r.id and status = 'active';
  if n <> r.max_players then return 'players_missing'; end if;
  if exists (select 1 from public.game_players where room_id = r.id and status = 'active' and (seat is null or seat > r.max_players)) then
    return 'seat_required';
  end if;
  if exists (select 1 from public.game_players where room_id = r.id and status = 'active' and not has_deck) then return 'deck_required'; end if;
  if exists (select 1 from public.game_players where room_id = r.id and status = 'active' and user_id <> r.host_id and not ready) then
    return 'not_ready';
  end if;
  if r.mode = '2v2' and (
       (select count(*) from public.game_players where room_id = r.id and status = 'active' and team = 1) <> 2 or
       (select count(*) from public.game_players where room_id = r.id and status = 'active' and team = 2) <> 2) then
    return 'teams_unbalanced';
  end if;
  return null;
end $$;

create or replace function public.game_start(p_room uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_room_for_update(p_room);
  problem text;
  d record;
  m record;
begin
  perform public._game_require_member(p_room, u);
  perform public._game_require_host(r, u);
  if r.status <> 'lobby' then perform public._game_fail('not_in_lobby'); end if;
  problem := public._game_start_problem(r);
  if problem is not null then perform public._game_fail(problem); end if;

  -- Los jugadores que salieron del lobby no participan.
  delete from public.game_decks g using public.game_players p
   where p.room_id = p_room and g.room_id = p_room and g.user_id = p.user_id and p.status = 'left';
  delete from public.game_players where room_id = p_room and status = 'left';

  for d in select g.* from public.game_decks g join public.game_players p on p.room_id = g.room_id and p.user_id = g.user_id
            where g.room_id = p_room and p.status = 'active' loop
    for m in select * from public.game_setup_map where game_kind = r.game_kind loop
      insert into public.game_cards (room_id, owner_id, card_id, zone, zone_owner, pos, face_up, known_to)
      select p_room, d.user_id, x.card_id, m.zone, d.user_id,
             case when m.shuffle then random() else x.ord end, -- se re-baraja abajo con UUID aleatorios
             m.face_up,
             case when m.face_up or public._game_zone_vis(r.game_kind, m.zone) = 'hidden' then '{}'::uuid[] else array[d.user_id] end
        from (
          select d.legend as card_id, 0 as ord where m.deck_section = 'legend' and d.legend is not null
          union all
          select d.champion, 0 where m.deck_section = 'champion' and d.champion is not null
          union all
          select e ->> 'card_id', row_number() over () from jsonb_array_elements(d.cards) e
                 cross join generate_series(1, (e ->> 'qty')::int)
           where m.deck_section not in ('legend', 'champion') and e ->> 'zone' = m.deck_section
        ) x;
      if m.shuffle then
        -- Barajado criptográficamente seguro: orden por UUID v4 aleatorio.
        update public.game_cards c set pos = s.rn - 1
          from (select id, row_number() over (order by gen_random_uuid()) rn from public.game_cards
                 where room_id = p_room and zone_owner = d.user_id and zone = m.zone) s
         where c.id = s.id;
      else
        perform public._game_renumber(p_room, d.user_id, m.zone);
      end if;
    end loop;
  end loop;

  update public.game_rooms set status = 'playing', started_at = now(), version = 1, last_activity_at = now() where id = p_room;
  insert into public.game_actions (room_id, version, actor_id, client_action_id, type, summary)
  values (p_room, 1, u, gen_random_uuid(), 'start', jsonb_build_object('mode', r.mode));
  insert into public.game_snapshots (room_id, version, cards, players)
  select p_room, 1, coalesce((select jsonb_agg(to_jsonb(c)) from public.game_cards c where c.room_id = p_room), '[]'), public._game_players_json(p_room);
  perform public._game_emit_lobby(p_room);
  return jsonb_build_object('version', 1);
end $$;

create or replace function public.game_end(p_room uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_room_for_update(p_room);
begin
  perform public._game_require_member(p_room, u);
  perform public._game_require_host(r, u);
  if r.status not in ('lobby', 'playing') then perform public._game_fail('already_ended'); end if;
  -- Termina la mesa. No decide ganadores: eso lo acuerdan los jugadores.
  update public.game_rooms set status = case when r.status = 'lobby' then 'closed' else 'finished' end, ended_at = now() where id = p_room;
  perform public._game_emit_lobby(p_room);
end $$;

create or replace function public.game_get_room(p_room uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms;
  my_deck text;
begin
  select * into r from public.game_rooms where id = p_room;
  if not found then perform public._game_fail('room_not_found'); end if;
  perform public._game_require_member(p_room, u);
  select name into my_deck from public.game_decks where room_id = p_room and user_id = u;
  return jsonb_build_object(
    'id', r.id, 'code', r.code, 'host_id', r.host_id, 'game_kind', r.game_kind, 'mode', r.mode,
    'max_players', r.max_players, 'field_slots', r.field_slots, 'status', r.status, 'version', r.version,
    'lobby_version', r.lobby_version, 'created_at', r.created_at, 'started_at', r.started_at,
    'players', public._game_players_json(p_room), 'my_deck', my_deck,
    'start_problem', case when r.status = 'lobby' then public._game_start_problem(r) end);
end $$;

create or replace function public.game_my_rooms() returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'code', r.code, 'mode', r.mode, 'status', r.status,
           'max_players', r.max_players, 'is_host', r.host_id = auth.uid(),
           'players', (select count(*) from public.game_players x where x.room_id = r.id and x.status = 'active'),
           'last_activity_at', r.last_activity_at) order by r.last_activity_at desc), '[]'::jsonb)
    from public.game_rooms r join public.game_players p on p.room_id = r.id
   where p.user_id = auth.uid() and p.status = 'active' and r.status in ('lobby', 'playing')
$$;

-- ============================================================== estado de la mesa

-- Vista completa de la mesa para quien la pide (para cargar y para recuperarse tras desconexión).
create or replace function public.game_get_view(p_room uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms;
  zones jsonb;
begin
  select * into r from public.game_rooms where id = p_room;
  if not found then perform public._game_fail('room_not_found'); end if;
  perform public._game_require_member(p_room, u);
  select coalesce(jsonb_agg(jsonb_build_object('o', o, 'z', z)), '[]'::jsonb) into zones from (
    select p.user_id::text o, zd.zone z from public.game_players p
      join public.game_zone_defs zd on zd.game_kind = r.game_kind and zd.scope = 'player'
     where p.room_id = p_room and p.seat is not null
    union all
    select '', zd.zone from public.game_zone_defs zd where zd.game_kind = r.game_kind and zd.scope = 'shared'
  ) x;
  return jsonb_build_object('v', r.version, 'status', r.status, 'players', public._game_players_json(p_room),
                            'zones', public._game_zones_json(p_room, r.game_kind, zones, u));
end $$;

-- Historial público (sin cartas ocultas) a partir de una versión.
create or replace function public.game_history(p_room uuid, p_after bigint default 0, p_limit int default 200) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := public._game_uid();
begin
  perform public._game_require_member(p_room, u);
  return (select coalesce(jsonb_agg(jsonb_build_object('v', a.version, 'actor', a.actor_id, 'type', a.type, 'summary', a.summary,
            'reversible', a.reversible, 'undone', a.undone_by is not null, 'undo_of', a.undo_of, 'at', a.created_at) order by a.version), '[]'::jsonb)
            from (select * from public.game_actions where room_id = p_room and version > coalesce(p_after, 0)
                   order by version desc limit least(greatest(coalesce(p_limit, 200), 1), 500)) a);
end $$;

-- ---------------------------------------------------------- acciones

-- Carta propia de la sala, bloqueada para modificar.
create or replace function public._game_own_card(p_room uuid, p_card uuid, p_user uuid) returns public.game_cards
language plpgsql set search_path = '' as $$
declare c public.game_cards;
begin
  select * into c from public.game_cards where id = p_card and room_id = p_room for update;
  if not found then perform public._game_fail('card_not_found'); end if;
  if c.owner_id <> p_user then perform public._game_fail('not_your_card'); end if;
  return c;
end $$;

create or replace function public._game_uuid_list(p jsonb, p_max int default 200) returns uuid[]
language plpgsql immutable set search_path = '' as $$
declare out uuid[];
begin
  if jsonb_typeof(p) <> 'array' or jsonb_array_length(p) = 0 then perform public._game_fail('invalid_payload'); end if;
  if jsonb_array_length(p) > p_max then perform public._game_fail('too_many_cards'); end if;
  begin
    select array_agg(v order by o) into out
      from (select (e #>> '{}')::uuid v, min(o) o from jsonb_array_elements(p) with ordinality t(e, o) group by 1) s;
  exception when others then perform public._game_fail('invalid_payload');
  end;
  return out;
end $$;

-- Convierte a uuid o falla con un error controlado.
create or replace function public._game_uuid(p text) returns uuid
language plpgsql immutable set search_path = '' as $$
begin
  if p is null then perform public._game_fail('invalid_payload'); end if;
  return p::uuid;
exception when invalid_text_representation then
  perform public._game_fail('invalid_payload');
end $$;

create or replace function public._game_zone_key(p_owner uuid, p_zone text) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('o', coalesce(p_owner::text, ''), 'z', p_zone)
$$;

-- Posiciones actuales de una zona {id: pos}.
create or replace function public._game_positions(p_room uuid, p_owner uuid, p_zone text) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(id, pos), '{}'::jsonb) from public.game_cards
   where room_id = p_room and zone = p_zone and zone_owner is not distinct from p_owner
$$;

-- Mueve una carta (ya bloqueada y validada) a una zona. Devuelve la fila resultante.
-- Si la carta deja de ser visible para alguien, recibe un id nuevo.
create or replace function public._game_place(c public.game_cards, p_kind text, p_zone text, p_owner uuid, p_slot int,
                                              p_pos double precision, p_face text) returns public.game_cards
language plpgsql set search_path = '' as $$
declare
  vis text := public._game_zone_vis(p_kind, p_zone);
  nc public.game_cards := c;
  old_visible uuid[];
  same_zone boolean := c.zone = p_zone and c.zone_owner is not distinct from p_owner and c.slot = p_slot;
begin
  nc.zone := p_zone; nc.zone_owner := p_owner; nc.slot := p_slot; nc.pos := p_pos;
  nc.attached_to := null;
  if not same_zone then
    if vis = 'public' then
      nc.face_up := coalesce(p_face, 'up') = 'up';
      nc.known_to := case when nc.face_up then '{}'::uuid[] else array[c.owner_id] end;
    elsif vis = 'owner' then
      nc.face_up := false; nc.known_to := array[c.owner_id];
    else
      nc.face_up := false; nc.known_to := '{}'::uuid[];
    end if;
    if vis <> 'public' then nc.tapped := false; nc.counters := '{}'::jsonb; end if;
  elsif vis = 'public' and p_face is not null then
    nc.face_up := p_face = 'up';
    nc.known_to := case when nc.face_up then '{}'::uuid[] else array[c.owner_id] end;
  end if;
  -- ¿Alguien que la veía deja de verla? → id nuevo (no rastreable).
  if (c.face_up and not nc.face_up)
     or not (c.known_to <@ nc.known_to or nc.face_up)
     or (not same_zone and vis <> 'public' and public._game_zone_vis(p_kind, c.zone) = 'public') then
    nc.id := gen_random_uuid();
  end if;
  update public.game_cards set attached_to = null where attached_to = c.id;
  update public.game_cards set id = nc.id, zone = nc.zone, zone_owner = nc.zone_owner, slot = nc.slot, pos = nc.pos,
         face_up = nc.face_up, known_to = nc.known_to, tapped = nc.tapped, attached_to = null, counters = nc.counters
   where id = c.id;
  return nc;
end $$;

-- Ejecuta una acción. Devuelve { v, zones (vista del actor), result }.
-- Todas las acciones bloquean la sala (FOR UPDATE): se aplican en serie, sin sobrescrituras.
create or replace function public.game_act(p_room uuid, p_client_action_id uuid, p_expected_version bigint, p_type text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms;
  prev public.game_actions;
  zones jsonb := '[]'::jsonb;        -- zonas afectadas [{o,z}]
  before jsonb := '[]'::jsonb;       -- filas anteriores (para deshacer)
  after_ids uuid[] := '{}';          -- ids resultantes (para deshacer)
  summary jsonb := '{}'::jsonb;
  reversible boolean := false;
  result jsonb := '{}'::jsonb;
  players_changed boolean := false;
  player_inverse jsonb;
  inverse jsonb;
  vers bigint;
  c public.game_cards;
  nc public.game_cards;
  ids uuid[];
  zd public.game_zone_defs;
  to_zone text; to_owner uuid; to_slot int; idx double precision; face text;
  n int; i int; k text; val int;
  pub_cards jsonb; hidden_n int;
  pl public.game_players;
  target public.game_actions;
  undo_id bigint;
  new_id bigint;
  positions jsonb := '{}'::jsonb;    -- posiciones previas de las zonas tocadas (para deshacer con orden exacto)
  t uuid;
  tmp jsonb;
begin
  if p_client_action_id is null then perform public._game_fail('invalid_payload'); end if;
  p_payload := coalesce(p_payload, '{}'::jsonb);
  if jsonb_typeof(p_payload) <> 'object' or length(p_payload::text) > 20000 then perform public._game_fail('invalid_payload'); end if;

  r := public._game_room_for_update(p_room);
  perform public._game_require_member(p_room, u);

  -- Idempotencia: un reintento con el mismo id devuelve el resultado guardado.
  select * into prev from public.game_actions where room_id = p_room and actor_id = u and client_action_id = p_client_action_id;
  if found then
    return jsonb_build_object('v', r.version, 'duplicate', true, 'result', prev.result,
      'zones', public._game_zones_json(p_room, r.game_kind, coalesce(prev.result -> '_zones', '[]'::jsonb), u));
  end if;

  if r.status <> 'playing' then perform public._game_fail('not_playing'); end if;
  -- Protección frente a ráfagas: máximo 60 acciones en 10 s por jugador.
  if (select count(*) from public.game_actions where actor_id = u and room_id = p_room and created_at > now() - interval '10 seconds') >= 60 then
    perform public._game_fail('rate_limited');
  end if;
  -- Las acciones globales exigen la versión exacta; el resto comprueba sus precondiciones (las cartas
  -- siguen existiendo con ese id y son del jugador), así dos jugadores pueden mover a la vez.
  if p_type in ('shuffle', 'undo', 'mulligan') and p_expected_version is not null and p_expected_version <> r.version then
    perform public._game_fail('version_conflict');
  end if;

  case p_type
  -- ---------------------------------------------------- mover cartas
  when 'move' then
    ids := public._game_uuid_list(p_payload -> 'cards', 60);
    to_zone := p_payload ->> 'zone';
    select * into zd from public.game_zone_defs where game_kind = r.game_kind and zone = to_zone;
    if not found then perform public._game_fail('invalid_zone'); end if;
    if zd.scope = 'shared' then
      to_owner := null;
      to_slot := coalesce((p_payload ->> 'slot')::int, 1);
      if to_slot not between 1 and r.field_slots then perform public._game_fail('invalid_slot'); end if;
    else
      to_owner := u; -- solo puedes mover cartas a tus propias zonas
      if p_payload ? 'owner' and public._game_uuid(p_payload ->> 'owner') <> u then perform public._game_fail('not_your_zone'); end if;
      to_slot := 0;
    end if;
    face := p_payload ->> 'face';
    if face is not null and face not in ('up', 'down') then perform public._game_fail('invalid_payload'); end if;
    -- posición: índice (0 = arriba/izquierda) o 'bottom'
    if p_payload ->> 'position' = 'bottom' or p_payload -> 'index' is null or jsonb_typeof(p_payload -> 'index') = 'null' then
      idx := 1e9;
    else
      idx := (p_payload ->> 'index')::int - 0.5;
    end if;
    pub_cards := '[]'; hidden_n := 0; i := 0;
    positions := public._game_positions(p_room, to_owner, to_zone) || positions;
    foreach t in array ids loop
      c := public._game_own_card(p_room, t, u);
      positions := public._game_positions(p_room, c.zone_owner, c.zone) || positions;
      before := before || to_jsonb(c) || coalesce((select jsonb_agg(to_jsonb(x)) from public.game_cards x where x.attached_to = c.id), '[]');
      after_ids := after_ids || array(select x.id from public.game_cards x where x.attached_to = c.id);
      zones := zones || public._game_zone_key(c.zone_owner, c.zone);
      nc := public._game_place(c, r.game_kind, to_zone, to_owner, to_slot, idx + i * 1e-6, face);
      after_ids := after_ids || nc.id;
      if c.face_up or nc.face_up then pub_cards := pub_cards || to_jsonb(c.card_id); else hidden_n := hidden_n + 1; end if;
      summary := jsonb_set(summary, '{from}', coalesce(summary -> 'from', '[]') || jsonb_build_array(jsonb_build_object('o', c.zone_owner, 'z', c.zone)));
      i := i + 1;
    end loop;
    zones := zones || public._game_zone_key(to_owner, to_zone);
    summary := summary || jsonb_build_object('to', jsonb_build_object('o', to_owner, 'z', to_zone, 's', to_slot), 'cards', pub_cards, 'hidden', hidden_n, 'n', i);
    reversible := true;

  -- ---------------------------------------------------- robar (de una pila ordenada propia a otra zona propia)
  when 'draw' then
    n := coalesce((p_payload ->> 'count')::int, 1);
    if n not between 1 and 60 then perform public._game_fail('invalid_count'); end if;
    to_zone := coalesce(p_payload ->> 'to', 'hand');
    k := coalesce(p_payload ->> 'from', 'deck');
    select * into zd from public.game_zone_defs where game_kind = r.game_kind and zone = k and scope = 'player' and ordered;
    if not found then perform public._game_fail('invalid_zone'); end if;
    select * into zd from public.game_zone_defs where game_kind = r.game_kind and zone = to_zone and scope = 'player';
    if not found then perform public._game_fail('invalid_zone'); end if;
    face := p_payload ->> 'face';
    pub_cards := '[]'; i := 0;
    positions := public._game_positions(p_room, u, k) || public._game_positions(p_room, u, to_zone);
    for c in select * from public.game_cards where room_id = p_room and zone_owner = u and zone = k order by pos limit n for update loop
      before := before || to_jsonb(c);
      nc := public._game_place(c, r.game_kind, to_zone, u, 0, 1e9 + i, face);
      after_ids := after_ids || nc.id;
      if nc.face_up then pub_cards := pub_cards || to_jsonb(c.card_id); end if;
      i := i + 1;
    end loop;
    if i = 0 then perform public._game_fail('zone_empty'); end if;
    zones := jsonb_build_array(public._game_zone_key(u, k), public._game_zone_key(u, to_zone));
    summary := jsonb_build_object('from', jsonb_build_array(jsonb_build_object('o', u, 'z', k)), 'to', jsonb_build_object('o', u, 'z', to_zone), 'n', i, 'cards', pub_cards);
    reversible := true;

  -- ---------------------------------------------------- barajar (ids nuevos, nadie conoce el orden)
  when 'shuffle' then
    k := coalesce(p_payload ->> 'zone', 'deck');
    select * into zd from public.game_zone_defs where game_kind = r.game_kind and zone = k and scope = 'player' and ordered;
    if not found then perform public._game_fail('invalid_zone'); end if;
    update public.game_cards gc set id = gen_random_uuid(), pos = s.rn - 1, known_to = '{}', face_up = false, tapped = false, counters = '{}'
      from (select x.id, row_number() over (order by gen_random_uuid()) rn from public.game_cards x
             where x.room_id = p_room and x.zone_owner = u and x.zone = k) s
     where gc.id = s.id;
    get diagnostics n = row_count;
    zones := jsonb_build_array(public._game_zone_key(u, k));
    summary := jsonb_build_object('z', k, 'n', n);

  -- ---------------------------------------------------- girar / enderezar
  when 'tap' then
    ids := public._game_uuid_list(p_payload -> 'cards', 60);
    foreach t in array ids loop
      c := public._game_own_card(p_room, t, u);
      if public._game_zone_vis(r.game_kind, c.zone) <> 'public' then perform public._game_fail('zone_not_public'); end if;
      before := before || to_jsonb(c);
      after_ids := after_ids || c.id;
      update public.game_cards set tapped = coalesce((p_payload ->> 'value')::boolean, not c.tapped) where id = c.id;
      zones := zones || public._game_zone_key(c.zone_owner, c.zone);
    end loop;
    summary := jsonb_build_object('n', array_length(ids, 1), 'value', p_payload -> 'value',
      'cards', (select coalesce(jsonb_agg(x.card_id), '[]') from public.game_cards x where x.id = any (ids) and x.face_up));
    reversible := true;

  -- ---------------------------------------------------- boca arriba / boca abajo (zonas públicas)
  when 'flip' then
    ids := public._game_uuid_list(p_payload -> 'cards', 60);
    pub_cards := '[]'; i := 0;
    foreach t in array ids loop
      c := public._game_own_card(p_room, t, u);
      if public._game_zone_vis(r.game_kind, c.zone) <> 'public' then perform public._game_fail('zone_not_public'); end if;
      before := before || to_jsonb(c);
      face := case when coalesce((p_payload ->> 'face_up')::boolean, not c.face_up) then 'up' else 'down' end;
      nc := public._game_place(c, r.game_kind, c.zone, c.zone_owner, c.slot, c.pos, face);
      after_ids := after_ids || nc.id;
      if nc.face_up then pub_cards := pub_cards || to_jsonb(c.card_id); end if;
      zones := zones || public._game_zone_key(c.zone_owner, c.zone);
      i := i + 1;
    end loop;
    summary := jsonb_build_object('n', i, 'cards', pub_cards, 'face_up', face = 'up');
    reversible := true;

  -- ---------------------------------------------------- revelar a todos o a jugadores concretos (irreversible)
  when 'reveal' then
    ids := public._game_uuid_list(p_payload -> 'cards', 60);
    if p_payload -> 'to' = '"all"'::jsonb or p_payload -> 'to' is null then
      tmp := (select jsonb_agg(user_id) from public.game_players where room_id = p_room and status <> 'kicked');
    else
      tmp := (select jsonb_agg(p.user_id) from public.game_players p
               where p.room_id = p_room and p.status <> 'kicked' and p.user_id::text in (select jsonb_array_elements_text(p_payload -> 'to')));
      if tmp is null then perform public._game_fail('invalid_payload'); end if;
    end if;
    pub_cards := '[]';
    foreach t in array ids loop
      c := public._game_own_card(p_room, t, u);
      update public.game_cards set known_to = array(select distinct x from unnest(c.known_to || array(select (jsonb_array_elements_text(tmp))::uuid)) x)
       where id = c.id;
      zones := zones || public._game_zone_key(c.zone_owner, c.zone);
      if p_payload -> 'to' is null or p_payload -> 'to' = '"all"'::jsonb then pub_cards := pub_cards || to_jsonb(c.card_id); end if;
    end loop;
    summary := jsonb_build_object('n', array_length(ids, 1), 'to', coalesce(p_payload -> 'to', '"all"'), 'cards', pub_cards);

  -- ---------------------------------------------------- ocultar de nuevo (vuelve a ser privada, id nuevo)
  when 'hide' then
    ids := public._game_uuid_list(p_payload -> 'cards', 60);
    foreach t in array ids loop
      c := public._game_own_card(p_room, t, u);
      if c.face_up then perform public._game_fail('card_face_up'); end if;
      update public.game_cards set id = gen_random_uuid(),
             known_to = case when public._game_zone_vis(r.game_kind, c.zone) = 'hidden' then '{}'::uuid[] else array[u] end
       where id = c.id;
      update public.game_cards set attached_to = null where attached_to = c.id;
      zones := zones || public._game_zone_key(c.zone_owner, c.zone);
    end loop;
    summary := jsonb_build_object('n', array_length(ids, 1));

  -- ---------------------------------------------------- mirar las primeras N cartas de una pila propia
  when 'look' then
    k := coalesce(p_payload ->> 'zone', 'deck');
    select * into zd from public.game_zone_defs where game_kind = r.game_kind and zone = k and scope = 'player' and ordered;
    if not found then perform public._game_fail('invalid_zone'); end if;
    n := (p_payload ->> 'count')::int; -- null = todas
    if n is not null and n not between 1 and 300 then perform public._game_fail('invalid_count'); end if;
    update public.game_cards gc set known_to = array(select distinct x from unnest(gc.known_to || array[u]) x)
      where gc.id in (select y.id from public.game_cards y where y.room_id = p_room and y.zone_owner = u and y.zone = k order by y.pos limit n);
    get diagnostics i = row_count;
    zones := jsonb_build_array(public._game_zone_key(u, k));
    summary := jsonb_build_object('z', k, 'n', i, 'all', n is null);

  -- ---------------------------------------------------- contadores de carta
  when 'counter' then
    t := public._game_uuid(p_payload ->> 'card');
    k := coalesce(p_payload ->> 'key', 'n');
    if k !~ '^[a-z0-9_]{1,16}$' then perform public._game_fail('invalid_payload'); end if;
    c := public._game_own_card(p_room, t, u);
    if public._game_zone_vis(r.game_kind, c.zone) <> 'public' then perform public._game_fail('zone_not_public'); end if;
    before := jsonb_build_array(to_jsonb(c)); after_ids := array[c.id];
    val := case when p_payload ? 'value' then (p_payload ->> 'value')::int else coalesce((c.counters ->> k)::int, 0) + coalesce((p_payload ->> 'delta')::int, 1) end;
    if val not between -999 and 999 then perform public._game_fail('invalid_count'); end if;
    update public.game_cards set counters = case when val = 0 then counters - k else jsonb_set(counters, array[k], to_jsonb(val)) end where id = c.id;
    zones := jsonb_build_array(public._game_zone_key(c.zone_owner, c.zone));
    summary := jsonb_build_object('key', k, 'value', val, 'card', case when c.face_up then c.card_id end);
    reversible := true;

  -- ---------------------------------------------------- apilar / separar (misma zona, un nivel)
  when 'attach' then
    c := public._game_own_card(p_room, public._game_uuid(p_payload ->> 'card'), u);
    if public._game_zone_vis(r.game_kind, c.zone) <> 'public' then perform public._game_fail('zone_not_public'); end if;
    before := jsonb_build_array(to_jsonb(c)); after_ids := array[c.id];
    if p_payload -> 'to' is null or jsonb_typeof(p_payload -> 'to') = 'null' then
      update public.game_cards set attached_to = null where id = c.id;
    else
      nc := public._game_own_card(p_room, public._game_uuid(p_payload ->> 'to'), u);
      if nc.id = c.id or nc.zone <> c.zone or nc.zone_owner is distinct from c.zone_owner or nc.slot <> c.slot then
        perform public._game_fail('invalid_attach');
      end if;
      if nc.attached_to is not null or exists (select 1 from public.game_cards where attached_to = c.id) then
        perform public._game_fail('invalid_attach');
      end if;
      update public.game_cards set attached_to = nc.id where id = c.id;
    end if;
    zones := jsonb_build_array(public._game_zone_key(c.zone_owner, c.zone));
    summary := jsonb_build_object('attach', p_payload -> 'to' is not null and jsonb_typeof(p_payload -> 'to') <> 'null');
    reversible := true;

  -- ---------------------------------------------------- mulligan manual: las cartas elegidas al fondo y robar otras tantas
  when 'mulligan' then
    ids := public._game_uuid_list(p_payload -> 'cards', 60);
    i := 0;
    foreach t in array ids loop
      c := public._game_own_card(p_room, t, u);
      if c.zone <> 'hand' then perform public._game_fail('card_not_in_hand'); end if;
      perform public._game_place(c, r.game_kind, 'deck', u, 0, 1e9 + i, null);
      i := i + 1;
    end loop;
    perform public._game_renumber(p_room, u, 'deck');
    n := 0;
    for c in select * from public.game_cards where room_id = p_room and zone_owner = u and zone = 'deck' order by pos limit i for update loop
      perform public._game_place(c, r.game_kind, 'hand', u, 0, 1e9 + n, null);
      n := n + 1;
    end loop;
    zones := jsonb_build_array(public._game_zone_key(u, 'hand'), public._game_zone_key(u, 'deck'));
    summary := jsonb_build_object('n', i);

  -- ---------------------------------------------------- marcador manual del jugador
  when 'player_counter' then
    k := coalesce(p_payload ->> 'key', 'score');
    if k !~ '^[a-z0-9_]{1,16}$' then perform public._game_fail('invalid_payload'); end if;
    select * into pl from public.game_players where room_id = p_room and user_id = u;
    player_inverse := jsonb_build_object('user', u, 'counters', pl.counters);
    val := case when p_payload ? 'value' then (p_payload ->> 'value')::int else coalesce((pl.counters ->> k)::int, 0) + coalesce((p_payload ->> 'delta')::int, 1) end;
    if val not between -999 and 999 then perform public._game_fail('invalid_count'); end if;
    update public.game_players set counters = jsonb_set(counters, array[k], to_jsonb(val)) where room_id = p_room and user_id = u;
    players_changed := true;
    summary := jsonb_build_object('key', k, 'value', val);
    reversible := true;

  -- ---------------------------------------------------- dado / moneda (aleatorio del servidor)
  when 'roll' then
    n := coalesce((p_payload ->> 'sides')::int, 6);
    if n not between 2 and 100 then perform public._game_fail('invalid_count'); end if;
    val := (('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))::bit(32)::bigint % n) + 1;
    summary := jsonb_build_object('sides', n, 'value', val);
    result := jsonb_build_object('value', val);

  -- ---------------------------------------------------- deshacer (conservador)
  when 'undo' then
    -- Solo la última acción de la mesa que no esté deshecha; debe ser tuya y reversible.
    -- Así nunca se revierte nada posterior de otro jugador.
    select * into target from public.game_actions
     where room_id = p_room and type <> 'undo' and type <> 'start' and undone_by is null
     order by version desc limit 1;
    if not found then perform public._game_fail('nothing_to_undo'); end if;
    if exists (select 1 from public.game_actions where room_id = p_room and version > target.version and type <> 'undo' and undone_by is null) then
      perform public._game_fail('undo_blocked');
    end if;
    if target.actor_id <> u then perform public._game_fail('undo_not_yours'); end if;
    if not target.reversible or target.inverse is null then perform public._game_fail('not_reversible'); end if;
    -- El estado debe coincidir con el que dejó la acción (los ids siguen existiendo).
    if exists (select 1 from jsonb_array_elements_text(coalesce(target.inverse -> 'after', '[]')) x
                where not exists (select 1 from public.game_cards gc where gc.id = x::uuid and gc.room_id = p_room)) then
      perform public._game_fail('undo_state_changed');
    end if;
    zones := coalesce(target.inverse -> 'zones', '[]');
    delete from public.game_cards where room_id = p_room and id in (select x::uuid from jsonb_array_elements_text(coalesce(target.inverse -> 'after', '[]')) x);
    insert into public.game_cards select * from jsonb_populate_recordset(null::public.game_cards, coalesce(target.inverse -> 'before', '[]'));
    update public.game_cards gc set pos = (target.inverse -> 'positions' ->> gc.id::text)::double precision
     where gc.room_id = p_room and target.inverse -> 'positions' ? gc.id::text;
    if target.inverse ? 'player' then
      update public.game_players set counters = target.inverse -> 'player' -> 'counters'
       where room_id = p_room and user_id = (target.inverse -> 'player' ->> 'user')::uuid;
      players_changed := true;
    end if;
    summary := jsonb_build_object('of', target.version, 'type', target.type);
    undo_id := target.id;

  else
    perform public._game_fail('unknown_action');
  end case;

  -- Compacta las posiciones de las zonas tocadas.
  for tmp in select distinct e from jsonb_array_elements(zones) e loop
    perform public._game_renumber(p_room, nullif(tmp ->> 'o', '')::uuid, tmp ->> 'z');
  end loop;
  -- Zonas como conjunto ordenado y sin repetir.
  zones := (select coalesce(jsonb_agg(distinct e), '[]') from jsonb_array_elements(zones) e);

  if reversible then
    before := (select coalesce(jsonb_agg(e order by o), '[]') from (
                 select distinct on (e ->> 'id') e, o from jsonb_array_elements(before) with ordinality t(e, o) order by e ->> 'id', o) d);
    after_ids := array(select distinct x from unnest(after_ids) x);
    inverse := jsonb_build_object('before', before, 'after', to_jsonb(after_ids), 'zones', zones, 'positions', positions);
    if player_inverse is not null then inverse := inverse || jsonb_build_object('player', player_inverse); end if;
  end if;

  vers := r.version + 1;
  update public.game_rooms set version = vers, last_activity_at = now() where id = p_room;
  result := result || jsonb_build_object('_zones', zones);
  insert into public.game_actions (room_id, version, actor_id, client_action_id, type, summary, inverse, reversible, undo_of, result)
  values (p_room, vers, u, p_client_action_id, p_type, summary, inverse, reversible, (select version from public.game_actions where id = undo_id), result)
  returning id into new_id;
  if undo_id is not null then update public.game_actions set undone_by = new_id where id = undo_id; end if;

  -- Checkpoint cada 25 versiones.
  if vers % 25 = 0 then
    insert into public.game_snapshots (room_id, version, cards, players)
    select p_room, vers, coalesce((select jsonb_agg(to_jsonb(x)) from public.game_cards x where x.room_id = p_room), '[]'), public._game_players_json(p_room)
    on conflict do nothing;
  end if;

  perform public._game_emit_delta(p_room, r.game_kind, vers, zones,
    jsonb_build_object('v', vers, 'actor', u, 'type', p_type, 'summary', summary, 'reversible', reversible,
                       'undo_of', (select version from public.game_actions where id = undo_id), 'at', now()),
    players_changed);

  return jsonb_build_object('v', vers, 'result', result - '_zones',
    'zones', public._game_zones_json(p_room, r.game_kind, zones, u),
    'players', case when players_changed then public._game_players_json(p_room) end);
exception when data_exception then
  -- Números o ids mal formados en el payload: error controlado, sin detalles internos.
  perform public._game_fail('invalid_payload');
end $$;

-- ============================================================== permisos de ejecución

-- Las funciones son ejecutables por PUBLIC por defecto: se revoca todo y se concede solo lo necesario.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and (p.proname like 'game\_%' or p.proname like '\_game\_%') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

grant execute on function
  public.game_create_room(text, int, int),
  public.game_join_room(text),
  public.game_leave_room(uuid),
  public.game_kick(uuid, uuid),
  public.game_transfer_host(uuid, uuid),
  public.game_update_room(uuid, text, int, int),
  public.game_set_seat(uuid, int, uuid),
  public.game_set_team(uuid, int, uuid),
  public.game_select_deck(uuid, uuid),
  public.game_set_ready(uuid, boolean),
  public.game_start(uuid),
  public.game_end(uuid),
  public.game_get_room(uuid),
  public.game_my_rooms(),
  public.game_get_view(uuid),
  public.game_history(uuid, bigint, int),
  public.game_act(uuid, uuid, bigint, text, jsonb)
to authenticated;

-- ============================================================== Realtime: canales privados

-- ¿Puede el usuario actual escuchar este canal?
--   game:<sala>            → jugadores activos de la sala (presencia y avisos sin datos)
--   game:<sala>:<usuario>  → solo ese usuario (su vista privada)
create or replace function public.game_topic_allowed(p_topic text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  parts text[];
  rid uuid;
  u uuid := auth.uid();
begin
  if u is null or p_topic is null or p_topic !~ '^game:[0-9a-f-]{36}(:[0-9a-f-]{36})?$' then return false; end if;
  parts := string_to_array(p_topic, ':');
  rid := parts[2]::uuid;
  if not exists (select 1 from public.game_players where room_id = rid and user_id = u and status = 'active') then return false; end if;
  return array_length(parts, 1) = 2 or parts[3] = u::text;
end $$;
revoke all on function public.game_topic_allowed(text) from public, anon;
grant execute on function public.game_topic_allowed(text) to authenticated;

drop policy if exists "game: recibir" on realtime.messages;
create policy "game: recibir" on realtime.messages for select to authenticated
  using (realtime.messages.extension in ('broadcast', 'presence') and public.game_topic_allowed((select realtime.topic())));

-- Los clientes solo pueden publicar su presencia en el canal de la sala, nunca broadcasts.
drop policy if exists "game: presencia" on realtime.messages;
create policy "game: presencia" on realtime.messages for insert to authenticated
  with check (realtime.messages.extension = 'presence'
              and (select realtime.topic()) ~ '^game:[0-9a-f-]{36}$'
              and public.game_topic_allowed((select realtime.topic())));

-- Riftvault Play: correcciones de la auditoría técnica (2026-12-04).
--
-- Migración ADITIVA sobre 20261203000000_play.sql: solo redefine funciones game_* y añade
-- funciones nuevas. No borra tablas ni datos de partidas en curso.
--
--  C1  Los ids de carta no permiten rastrear cartas ocultas (también al deshacer).
--  A1  Realtime solo transporta avisos con la versión; los datos se piden siempre por RPC.
--  M1  Al expulsar en plena partida, las cartas del expulsado salen del campo compartido.
--  M2  Deshacer indica qué acción deshace, para poder reintentarlo con seguridad.
--  M4  Mantenimiento periódico (game_maintenance) con una política de retención documentada.
--  B*  Validaciones y errores controlados.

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
  -- Id nuevo (no rastreable) si:
  --  * deja de estar boca arriba, o alguien que la conocía deja de conocerla;
  --  * cambia de zona y queda oculta para alguien, salvo que pase boca abajo de una zona pública a
  --    otra (ahí los demás la siguen viendo moverse, como en una mesa física). (C1)
  if (c.face_up and not nc.face_up)
     or not (c.known_to <@ nc.known_to or nc.face_up)
     or (not same_zone and not nc.face_up and (vis <> 'public' or public._game_zone_vis(p_kind, c.zone) <> 'public')) then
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
  new_card uuid;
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
  -- B1: estas acciones exigen la versión (sin ella no hay garantía de que el jugador viera la mesa actual).
  if p_type in ('shuffle', 'undo', 'mulligan') then
    if p_expected_version is null then perform public._game_fail('version_required'); end if;
    if p_expected_version <> r.version then perform public._game_fail('version_conflict'); end if;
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
    -- B6: primero se roban otras tantas cartas de arriba del mazo y después las elegidas van al fondo,
    -- como en la mesa física. Así, con un mazo corto, nunca se vuelven a robar las devueltas.
    ids := public._game_uuid_list(p_payload -> 'cards', 60);
    foreach t in array ids loop
      c := public._game_own_card(p_room, t, u);
      if c.zone <> 'hand' then perform public._game_fail('card_not_in_hand'); end if;
    end loop;
    n := 0;
    for c in select * from public.game_cards where room_id = p_room and zone_owner = u and zone = 'deck' order by pos limit array_length(ids, 1) for update loop
      perform public._game_place(c, r.game_kind, 'hand', u, 0, 1e9 + n, null);
      n := n + 1;
    end loop;
    i := 0;
    foreach t in array ids loop
      c := public._game_own_card(p_room, t, u);
      perform public._game_place(c, r.game_kind, 'deck', u, 0, 1e9 + i, null);
      i := i + 1;
    end loop;
    zones := jsonb_build_array(public._game_zone_key(u, 'hand'), public._game_zone_key(u, 'deck'));
    summary := jsonb_build_object('n', i, 'drawn', n);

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
    -- M2: el cliente indica qué acción quiere deshacer; si ya no es la última, no se deshace otra.
    if p_payload ? 'of' and jsonb_typeof(p_payload -> 'of') <> 'null' and (p_payload ->> 'of')::bigint <> target.version then
      perform public._game_fail('undo_state_changed');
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
    -- C1: las cartas que vuelven a un estado oculto reciben un id nuevo. Su id anterior pudo
    -- verse mientras la acción deshecha las dejaba visibles; si reapareciera, delataría la carta.
    for t in select gc.id from public.game_cards gc
              where gc.room_id = p_room and not gc.face_up
                and gc.id in (select (e ->> 'id')::uuid from jsonb_array_elements(coalesce(target.inverse -> 'before', '[]')) e) loop
      new_card := gen_random_uuid();
      update public.game_cards set id = new_card where id = t;
      update public.game_cards set attached_to = new_card where room_id = p_room and attached_to = t;
    end loop;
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

  -- (B2: ya no se guardan snapshots: no se usaban para nada.)

  perform public._game_emit_delta(p_room, r.game_kind, vers, zones,
    jsonb_build_object('v', vers, 'actor', u, 'type', p_type, 'summary', summary, 'reversible', reversible,
                       'undo_of', (select version from public.game_actions where id = undo_id), 'at', now()),
    players_changed);

  return jsonb_build_object('v', vers, 'result', result - '_zones',
    'log', jsonb_build_object('v', vers, 'actor', u, 'type', p_type, 'summary', summary, 'reversible', reversible,
                              'undone', false, 'undo_of', (select version from public.game_actions where id = undo_id), 'at', now()),
    'zones', public._game_zones_json(p_room, r.game_kind, zones, u),
    'players', case when players_changed then public._game_players_json(p_room) end);
exception
  when data_exception then
    -- Números o ids mal formados en el payload: error controlado, sin detalles internos.
    perform public._game_fail('invalid_payload');
  when integrity_constraint_violation then
    -- B3: nunca se devuelve el error crudo de PostgreSQL (nombres de restricciones, columnas…).
    perform public._game_fail('conflict');
end $$;

-- ============================================================== A1: Realtime solo avisa

-- El evento ya no lleva datos: solo la versión. Cada cliente pide su vista con game_sync(), así
-- un mensaje Realtime (aunque alguien consiguiera falsificarlo) nunca puede imponer un estado.
create or replace function public._game_emit_delta(p_room uuid, p_kind text, p_version bigint, p_zones jsonb, p_log jsonb, p_players boolean) returns void
language plpgsql set search_path = '' as $$
declare pl record;
begin
  for pl in select user_id from public.game_players where room_id = p_room and status = 'active' loop
    perform realtime.send(jsonb_build_object('v', p_version), 'delta', 'game:' || p_room::text || ':' || pl.user_id::text, true);
  end loop;
end $$;

-- Vista completa (STABLE: todas las lecturas usan la misma instantánea de la base de datos).
create or replace function public._game_full_view(r public.game_rooms, p_viewer uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare zones jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('o', o, 'z', z)), '[]'::jsonb) into zones from (
    select p.user_id::text o, zd.zone z from public.game_players p
      join public.game_zone_defs zd on zd.game_kind = r.game_kind and zd.scope = 'player'
     where p.room_id = r.id and p.seat is not null and p.status <> 'kicked'
    union all
    select '', zd.zone from public.game_zone_defs zd where zd.game_kind = r.game_kind and zd.scope = 'shared'
  ) x;
  return jsonb_build_object('v', r.version, 'status', r.status, 'players', public._game_players_json(r.id),
                            'zones', public._game_zones_json(r.id, r.game_kind, zones, p_viewer));
end $$;

create or replace function public._game_log(p_room uuid, p_after bigint, p_limit int) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('v', a.version, 'actor', a.actor_id, 'type', a.type, 'summary', a.summary,
           'reversible', a.reversible, 'undone', a.undone_by is not null, 'undo_of', a.undo_of, 'at', a.created_at) order by a.version), '[]'::jsonb)
    from (select * from public.game_actions where room_id = p_room and version > coalesce(p_after, 0)
           order by version desc limit least(greatest(coalesce(p_limit, 200), 1), 500)) a
$$;

-- Sala visible para el usuario: mismo error si no existe o si no es miembro (B8).
create or replace function public._game_visible_room(p_room uuid, p_user uuid) returns public.game_rooms
language plpgsql stable set search_path = '' as $$
declare r public.game_rooms;
begin
  select * into r from public.game_rooms where id = p_room;
  if not found or not exists (select 1 from public.game_players where room_id = p_room and user_id = p_user and status = 'active') then
    perform public._game_fail('not_member');
  end if;
  return r;
end $$;

create or replace function public.game_get_view(p_room uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  return public._game_full_view(public._game_visible_room(p_room, public._game_uid()), auth.uid());
end $$;

create or replace function public.game_history(p_room uuid, p_after bigint default 0, p_limit int default 200) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public._game_visible_room(p_room, public._game_uid());
  return public._game_log(p_room, p_after, p_limit);
end $$;

-- Sincronización incremental: zonas que han cambiado después de p_after (ya filtradas para quien
-- pregunta), jugadores, estado e historial nuevo. Si el cliente está muy atrasado, vista completa.
create or replace function public.game_sync(p_room uuid, p_after bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_visible_room(p_room, u);
  zones jsonb;
begin
  if p_after is null or p_after < 1 or p_after > r.version or r.version - p_after > 200 then
    return public._game_full_view(r, u) || jsonb_build_object('full', true, 'log', public._game_log(p_room, p_after, 500));
  end if;
  select coalesce(jsonb_agg(distinct e), '[]'::jsonb) into zones
    from public.game_actions a, jsonb_array_elements(coalesce(a.result -> '_zones', '[]'::jsonb)) e
   where a.room_id = p_room and a.version > p_after;
  return jsonb_build_object('v', r.version, 'status', r.status, 'full', false, 'players', public._game_players_json(p_room),
                            'zones', public._game_zones_json(p_room, r.game_kind, zones, u), 'log', public._game_log(p_room, p_after, 500));
end $$;

revoke all on function public._game_full_view(public.game_rooms, uuid), public._game_log(uuid, bigint, int),
  public._game_visible_room(uuid, uuid), public.game_sync(uuid, bigint) from public, anon, authenticated;
grant execute on function public.game_sync(uuid, bigint) to authenticated;

-- ============================================================== M1: expulsar en plena partida

-- Registra una acción del sistema/anfitrión fuera de game_act (no reversible) y avisa a los jugadores.
create or replace function public._game_record(r public.game_rooms, p_actor uuid, p_type text, p_summary jsonb, p_zones jsonb) returns bigint
language plpgsql set search_path = '' as $$
declare vers bigint := r.version + 1;
begin
  update public.game_rooms set version = vers, last_activity_at = now() where id = r.id;
  insert into public.game_actions (room_id, version, actor_id, client_action_id, type, summary, reversible, result)
  values (r.id, vers, p_actor, gen_random_uuid(), p_type, p_summary, false, jsonb_build_object('_zones', p_zones));
  perform public._game_emit_delta(r.id, r.game_kind, vers, p_zones, null, true);
  return vers;
end $$;

create or replace function public.game_kick(p_room uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_room_for_update(p_room);
  c public.game_cards;
  zones jsonb := '[]'::jsonb;
  n int := 0;
begin
  perform public._game_require_member(p_room, u);
  perform public._game_require_host(r, u);
  if p_user is null then perform public._game_fail('player_not_found'); end if;
  if p_user = u then perform public._game_fail('cannot_kick_self'); end if;
  update public.game_players set status = 'kicked', ready = false,
         seat = case when r.status = 'lobby' then null else seat end, updated_at = now()
   where room_id = p_room and user_id = p_user and status <> 'kicked';
  if not found then perform public._game_fail('player_not_found'); end if;
  if r.status = 'lobby' then delete from public.game_decks where room_id = p_room and user_id = p_user; end if;
  if r.status = 'playing' then
    -- Nadie más puede mover sus cartas: las del campo compartido van a su descarte (las que estaban
    -- boca abajo siguen ocultas y reciben un id nuevo). Su zona deja de mostrarse en la mesa.
    for c in select * from public.game_cards g
              where g.room_id = p_room and g.owner_id = p_user and g.zone_owner is null
              order by g.slot, g.pos for update loop
      zones := zones || public._game_zone_key(null, c.zone);
      perform public._game_place(c, r.game_kind, 'trash', p_user, 0, 1e9 + n, case when c.face_up then 'up' else 'down' end);
      n := n + 1;
    end loop;
    zones := (select coalesce(jsonb_agg(distinct e), '[]'::jsonb) from jsonb_array_elements(zones || public._game_zone_key(p_user, 'trash')) e);
    perform public._game_renumber(p_room, p_user, 'trash');
    perform public._game_record(r, u, 'kick', jsonb_build_object('user', p_user, 'n', n), zones);
  end if;
  perform public._game_emit_lobby(p_room);
end $$;

revoke all on function public._game_record(public.game_rooms, uuid, text, jsonb, jsonb) from public, anon, authenticated;

-- ============================================================== M4: mantenimiento periódico
--
-- Política de retención (ver docs/riftvault-play.md):
--   * Se cierran las salas inactivas: lobby > 24 h, partida > 14 días, terminada > 3 días.
--   * Al cerrarse o terminar una partida ya no se puede deshacer: se borra el estado privado
--     guardado para deshacer (game_actions.inverse) y la copia privada de los mazos (game_decks).
--   * Las salas cerradas se borran del todo (cartas, jugadores, historial) 30 días después.
--   * Los intentos de unirse con código se guardan 1 día.
--   * game_snapshots ya no se genera (no tenía uso): se vacía.
-- Nunca toca salas en lobby o en partida activas, y no espera a salas bloqueadas por una acción
-- en curso (SKIP LOCKED): las procesa en la siguiente ejecución.
--
-- No es ejecutable desde la API. Se programa con pg_cron (Database → Extensions → pg_cron):
--   select cron.schedule('riftvault-play-maintenance', '17 * * * *', 'select public.game_maintenance()');
create or replace function public.game_maintenance(p_purge_after interval default interval '30 days') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  closed int; purged int; trimmed int; decks int; snaps int; attempts int;
begin
  with stale as (
    select id from public.game_rooms
     where (status = 'lobby' and last_activity_at < now() - interval '24 hours')
        or (status = 'playing' and last_activity_at < now() - interval '14 days')
        or (status = 'finished' and last_activity_at < now() - interval '3 days')
     for update skip locked)
  update public.game_rooms g set status = 'closed', ended_at = coalesce(g.ended_at, now())
    from stale where g.id = stale.id;
  get diagnostics closed = row_count;

  with done as (select id from public.game_rooms where status in ('finished', 'closed') for update skip locked)
  update public.game_actions a set inverse = null
    from done where a.room_id = done.id and a.inverse is not null;
  get diagnostics trimmed = row_count;

  with done as (select id from public.game_rooms where status in ('finished', 'closed') for update skip locked)
  delete from public.game_decks g using done where g.room_id = done.id;
  get diagnostics decks = row_count;

  with old as (
    select id from public.game_rooms
     where status = 'closed' and coalesce(ended_at, last_activity_at) < now() - p_purge_after
     for update skip locked)
  delete from public.game_rooms g using old where g.id = old.id; -- en cascada: jugadores, cartas, historial
  get diagnostics purged = row_count;

  delete from public.game_snapshots;
  get diagnostics snaps = row_count;
  delete from public.game_join_attempts where at < now() - interval '1 day';
  get diagnostics attempts = row_count;

  return jsonb_build_object('closed', closed, 'undo_data_trimmed', trimmed, 'deck_copies_deleted', decks,
                            'rooms_purged', purged, 'snapshots_deleted', snaps, 'join_attempts_deleted', attempts);
end $$;

revoke all on function public.game_maintenance(interval) from public, anon, authenticated;

-- M5: un solo aviso por acción en el canal de la sala (solo miembros activos pueden escucharlo).
-- Antes se enviaba uno por jugador al canal privado game:<sala>:<usuario>; con varias partidas a
-- la vez eso agotaba el límite de mensajes por segundo de Realtime (too_many_requests) y se perdían
-- avisos. Como el aviso ya no lleva datos (A1), no hace falta un canal por jugador.
create or replace function public._game_emit_delta(p_room uuid, p_kind text, p_version bigint, p_zones jsonb, p_log jsonb, p_players boolean) returns void
language plpgsql set search_path = '' as $$
begin
  perform realtime.send(jsonb_build_object('v', p_version), 'delta', 'game:' || p_room::text, true);
end $$;

-- ============================================================== B*: validaciones y errores controlados

-- B8: sala inexistente y sala ajena dan el mismo error (no revela si un id de sala existe).
create or replace function public._game_room_for_update(p_room uuid) returns public.game_rooms
language plpgsql set search_path = '' as $$
declare r public.game_rooms;
begin
  select * into r from public.game_rooms where id = p_room for update;
  if not found then perform public._game_fail('not_member'); end if;
  return r;
end $$;

create or replace function public.game_get_room(p_room uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  r public.game_rooms := public._game_visible_room(p_room, u);
  my_deck text;
begin
  select name into my_deck from public.game_decks where room_id = p_room and user_id = u;
  return jsonb_build_object(
    'id', r.id, 'code', r.code, 'host_id', r.host_id, 'game_kind', r.game_kind, 'mode', r.mode,
    'max_players', r.max_players, 'field_slots', r.field_slots, 'status', r.status, 'version', r.version,
    'lobby_version', r.lobby_version, 'created_at', r.created_at, 'started_at', r.started_at,
    'players', public._game_players_json(p_room), 'my_deck', my_deck,
    'start_problem', case when r.status = 'lobby' then public._game_start_problem(r) end);
end $$;

-- Texto visible para otros jugadores: sin caracteres de control y con longitud máxima.
create or replace function public._game_clean_text(p text, p_max int) returns text
language sql immutable set search_path = '' as $$
  select nullif(left(btrim(regexp_replace(coalesce(p, ''), '[[:cntrl:]]', '', 'g')), p_max), '')
$$;

create or replace function public._game_display_name(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(public._game_clean_text(pr.display_name, 40), 'Jugador')
    from (select 1) x left join public.profiles pr on pr.id = p_user
$$;

-- Identificador de carta del catálogo: letras, números, punto, guion y guion bajo (máx. 64).
create or replace function public._game_valid_card_id(p text) returns boolean
language sql immutable set search_path = '' as $$
  select p is not null and p ~ '^[A-Za-z0-9._-]{1,64}$'
$$;

-- B3: modalidad y número de campos validados (antes, un valor fuera de rango devolvía el error crudo).
create or replace function public._game_check_config(p_mode text, p_max_players int, p_field_slots int) returns int
language plpgsql immutable set search_path = '' as $$
declare maxp int;
begin
  if p_mode is null or p_mode not in ('1v1', 'ffa', '2v2') then perform public._game_fail('invalid_mode'); end if;
  maxp := case p_mode when '1v1' then 2 when '2v2' then 4 else coalesce(p_max_players, 4) end;
  if p_mode = 'ffa' and maxp not between 3 and 4 then perform public._game_fail('invalid_players'); end if;
  if p_field_slots is not null and p_field_slots not between 1 and 6 then perform public._game_fail('invalid_slots'); end if;
  return maxp;
end $$;

create or replace function public.game_create_room(p_mode text default '1v1', p_max_players int default null, p_field_slots int default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  u uuid := public._game_uid();
  maxp int := public._game_check_config(p_mode, p_max_players, p_field_slots);
  r public.game_rooms;
  tries int := 0;
begin
  perform public._game_cleanup();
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
  maxp := public._game_check_config(p_mode, p_max_players, p_field_slots);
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

-- B3: un asiento, equipo o estado nulo ya no se acepta en silencio (antes quedaba a null).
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
  if p_seat is null or p_seat not between 1 and r.max_players then perform public._game_fail('invalid_seat'); end if;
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
  if p_team is null or p_team not in (1, 2) then perform public._game_fail('invalid_team'); end if;
  update public.game_players set team = p_team, ready = false, updated_at = now() where room_id = p_room and user_id = target;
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
  if p_ready is null then perform public._game_fail('invalid_payload'); end if;
  if p_ready and not p.has_deck then perform public._game_fail('deck_required'); end if;
  if p_ready and p.seat is null then perform public._game_fail('seat_required'); end if;
  update public.game_players set ready = p_ready, updated_at = now() where room_id = p_room and user_id = u;
  perform public._game_emit_lobby(p_room);
end $$;

-- B4: los textos del mazo que verán los demás se validan (identificadores de carta y nombre).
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
  if (d.legend is not null and not public._game_valid_card_id(d.legend))
     or (d.champion is not null and not public._game_valid_card_id(d.champion)) then
    perform public._game_fail('invalid_deck');
  end if;
  -- Normaliza: card_id válido, qty entera 1..99 y zona conocida. Es validación técnica, no de reglas.
  if jsonb_typeof(d.cards) = 'array' and exists (
       select 1 from jsonb_array_elements(d.cards) e
        where jsonb_typeof(e -> 'card_id') <> 'string' or not public._game_valid_card_id(e ->> 'card_id')) then
    perform public._game_fail('invalid_deck');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('card_id', e ->> 'card_id', 'qty', (e ->> 'qty')::int, 'zone', e ->> 'zone')), '[]'::jsonb)
    into clean
    from jsonb_array_elements(case when jsonb_typeof(d.cards) = 'array' then d.cards else '[]'::jsonb end) e
   where (e ->> 'zone') in ('main', 'rune', 'battlefield', 'side')
     and jsonb_typeof(e -> 'qty') = 'number' and (e ->> 'qty')::numeric between 1 and 99 and (e ->> 'qty')::numeric = floor((e ->> 'qty')::numeric);
  if jsonb_array_length(clean) = 0 and d.legend is null and d.champion is null then
    perform public._game_fail('deck_empty');
  end if;
  if (select coalesce(sum((e ->> 'qty')::int), 0) from jsonb_array_elements(clean) e) > 300 then
    perform public._game_fail('deck_too_large');
  end if;
  insert into public.game_decks (room_id, user_id, source_deck_id, name, legend, champion, cards)
  values (p_room, u, d.id, coalesce(public._game_clean_text(d.name, 80), 'Mazo'), d.legend, d.champion, clean)
  on conflict (room_id, user_id) do update
    set source_deck_id = excluded.source_deck_id, name = excluded.name, legend = excluded.legend,
        champion = excluded.champion, cards = excluded.cards, created_at = now();
  update public.game_players set has_deck = true, ready = false, updated_at = now() where room_id = p_room and user_id = u;
  perform public._game_emit_lobby(p_room);
end $$;

revoke all on function public._game_clean_text(text, int), public._game_valid_card_id(text),
  public._game_check_config(text, int, int) from public, anon, authenticated;

-- B2: game_start ya no guarda snapshot (nunca se leían). Resto sin cambios.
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
  perform public._game_emit_lobby(p_room);
  return jsonb_build_object('version', 1);
end $$;


-- =====================================================================================
-- Verificación de SOLO LECTURA del esquema de Riftvault (base + Play) en staging.
--
-- Es UNA sola sentencia SELECT: no crea, modifica ni borra nada. Además, ejecútala siempre
-- dentro de una transacción de solo lectura, para que la base de datos rechace cualquier
-- escritura aunque alguien modificara este archivo:
--   PGOPTIONS='-c default_transaction_read_only=on' psql "$STAGING_DB_URL" -X -v ON_ERROR_STOP=1 -f scripts/staging/verify.sql
--   (o: node scripts/staging/push-migrations.mjs verify, que también lo fuerza)
--
-- Salida: severity | check | detail
--   error → configuración insegura o distinta de la esperada: NO continuar.
--   aviso → algo que ya existía antes de Play o que depende de la configuración por defecto
--           de Supabase; revisar, pero no bloquea.
--   ok    → correcto.
-- Si cambian las migraciones, actualiza las listas esperadas de este archivo.
-- =====================================================================================
with
exp_tables(name, area) as (values
  ('collection_items','base'), ('decks','base'), ('price_cache','base'), ('profiles','base'), ('value_snapshots','base'),
  ('game_actions','play'), ('game_cards','play'), ('game_decks','play'), ('game_join_attempts','play'), ('game_players','play'),
  ('game_rooms','play'), ('game_setup_map','play'), ('game_snapshots','play'), ('game_zone_defs','play')),
exp_policies(sch, tbl, name, cmd, roles) as (values
  ('public','collection_items','own items','ALL','{public}'),
  ('public','decks','own decks','ALL','{public}'),
  ('public','game_zone_defs','read zone defs','SELECT','{authenticated}'),
  ('public','price_cache','read prices','SELECT','{authenticated}'),
  ('public','profiles','own profile','ALL','{public}'),
  ('public','value_snapshots','own snapshots','ALL','{public}'),
  ('realtime','messages','game: presencia','INSERT','{authenticated}'),
  ('realtime','messages','game: recibir','SELECT','{authenticated}')),
-- Permisos de tabla esperados para authenticated (anon: ninguno en ninguna tabla).
exp_grants(tbl, priv) as (values
  ('profiles','SELECT'), ('profiles','INSERT'), ('profiles','UPDATE'), ('profiles','DELETE'),
  ('collection_items','SELECT'), ('collection_items','INSERT'), ('collection_items','UPDATE'), ('collection_items','DELETE'),
  ('decks','SELECT'), ('decks','INSERT'), ('decks','UPDATE'), ('decks','DELETE'),
  ('value_snapshots','SELECT'), ('value_snapshots','INSERT'), ('value_snapshots','UPDATE'), ('value_snapshots','DELETE'),
  ('price_cache','SELECT'), ('game_zone_defs','SELECT')),
-- RPC de Play: SECURITY DEFINER, search_path vacío, ejecutables por authenticated y NO por anon.
exp_rpc(name) as (values
  ('game_act'), ('game_create_room'), ('game_end'), ('game_get_room'), ('game_get_view'), ('game_history'), ('game_join_room'),
  ('game_kick'), ('game_leave_room'), ('game_my_rooms'), ('game_select_deck'), ('game_set_ready'), ('game_set_seat'),
  ('game_set_team'), ('game_start'), ('game_sync'), ('game_topic_allowed'), ('game_transfer_host'), ('game_update_room')),
-- Funciones que existen pero NO deben ser ejecutables desde la API.
exp_internal(name) as (
  select 'game_maintenance' union all
  select unnest(array['_game_card_json','_game_check_config','_game_clean_text','_game_cleanup','_game_display_name',
    '_game_emit_delta','_game_emit_lobby','_game_fail','_game_full_view','_game_log','_game_new_code','_game_norm_code',
    '_game_own_card','_game_pass_host','_game_place','_game_players_json','_game_positions','_game_record','_game_renumber',
    '_game_require_host','_game_require_member','_game_room_for_update','_game_start_problem','_game_uid','_game_uuid',
    '_game_uuid_list','_game_valid_card_id','_game_visible_room','_game_zone_json','_game_zone_key','_game_zone_vis',
    '_game_zones_json'])),
-- Funciones de la migración base (anteriores a Play).
exp_base_fn(name) as (values ('handle_new_user'), ('touch_updated_at')),
exp_versions(v) as (values ('20261202000000'), ('20261203000000'), ('20261204000000')),

tbls as (
  select c.oid, c.relname, c.relkind, c.relrowsecurity as rls
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')),
pols as (
  select schemaname as sch, tablename as tbl, policyname as name, cmd, roles::text as roles, permissive,
         coalesce(qual, '') as qual, coalesce(with_check, '') as wcheck
  from pg_policies where schemaname = 'public' or (schemaname = 'realtime' and tablename = 'messages')),
grants as (
  select g.table_name as tbl, g.grantee, g.privilege_type as priv
  from information_schema.role_table_grants g
  where g.table_schema = 'public' and g.grantee in ('anon', 'authenticated', 'PUBLIC')),
fns as (
  select p.oid, p.proname as name, p.prosecdef as secdef, p.prorettype = 'trigger'::regtype as is_trigger,
         coalesce(array_to_string(p.proconfig, ','), '') as cfg,
         has_function_privilege('anon', p.oid, 'execute') as anon_x,
         has_function_privilege('authenticated', p.oid, 'execute') as auth_x
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'),
hist as (
  select case when to_regclass('supabase_migrations.schema_migrations') is null then null
    else coalesce((xpath('/row/v/text()', query_to_xml(
      'select string_agg(version, '','' order by version) as v from supabase_migrations.schema_migrations', false, true, '')))[1]::text, '')
    end as versions),

checks(severity, chk, detail) as (
  -- ---------- Tablas y RLS
  select case when count(*) = 0 then 'ok' else 'error' end, 'Tablas esperadas presentes',
         coalesce(string_agg(e.name, ', '), '')
  from exp_tables e where not exists (select 1 from tbls t where t.relname = e.name and t.relkind in ('r', 'p'))
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Sin tablas, vistas ni tablas externas no esperadas en public',
         coalesce(string_agg(t.relname || ' (' || t.relkind::text || ')', ', '), '')
  from tbls t where not exists (select 1 from exp_tables e where e.name = t.relname and t.relkind in ('r', 'p'))
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'RLS activado en todas las tablas de public',
         coalesce(string_agg(t.relname, ', '), '')
  from tbls t where t.relkind in ('r', 'p') and not t.rls
  -- ---------- Políticas
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Políticas esperadas presentes (nombre, operación y roles exactos)',
         coalesce(string_agg(e.sch || '.' || e.tbl || ' :: ' || e.name, ', '), '')
  from exp_policies e
  where not exists (select 1 from pols p where p.sch = e.sch and p.tbl = e.tbl and p.name = e.name and p.cmd = e.cmd and p.roles = e.roles and p.permissive = 'PERMISSIVE')
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Sin políticas adicionales en public ni en realtime.messages',
         coalesce(string_agg(p.sch || '.' || p.tbl || ' :: ' || p.name || ' (' || p.cmd || ' ' || p.roles || ')', ', '), '')
  from pols p where not exists (select 1 from exp_policies e where e.sch = p.sch and e.tbl = p.tbl and e.name = p.name)
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Políticas sin condición (true) solo en lecturas permitidas',
         coalesce(string_agg(p.tbl || ' :: ' || p.name, ', '), '')
  from pols p
  where (p.qual in ('true', '') and p.cmd in ('SELECT', 'UPDATE', 'DELETE', 'ALL') or p.wcheck = 'true')
    and (p.sch, p.tbl, p.name) not in (('public', 'game_zone_defs', 'read zone defs'), ('public', 'price_cache', 'read prices'))
  union all
  select case when count(*) = 2 then 'ok' else 'error' end, 'Políticas Realtime de la mesa limitadas por game_topic_allowed',
         coalesce(string_agg(p.name, ', '), '')
  from pols p where p.sch = 'realtime' and (
    (p.name = 'game: recibir' and p.qual like '%game_topic_allowed%' and p.qual like '%broadcast%')
    or (p.name = 'game: presencia' and p.wcheck like '%game_topic_allowed%' and p.wcheck like '%presence%'))
  -- ---------- Permisos de tabla
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Tablas de juego: ningún permiso para anon ni PUBLIC',
         coalesce(string_agg(g.grantee || ':' || g.priv || ':' || g.tbl, ', '), '')
  from grants g join exp_tables e on e.name = g.tbl and e.area = 'play' where g.grantee in ('anon', 'PUBLIC')
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Tablas de juego: authenticated solo puede leer game_zone_defs',
         coalesce(string_agg(g.priv || ':' || g.tbl, ', '), '')
  from grants g join exp_tables e on e.name = g.tbl and e.area = 'play'
  where g.grantee = 'authenticated' and not (g.tbl = 'game_zone_defs' and g.priv = 'SELECT')
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Permisos esperados de authenticated presentes',
         coalesce(string_agg(e.priv || ':' || e.tbl, ', '), '')
  from exp_grants e where not exists (select 1 from grants g where g.grantee = 'authenticated' and g.tbl = e.tbl and g.priv = e.priv)
  union all
  select case when count(*) = 0 then 'ok' else 'aviso' end,
         'Tablas base: permisos de anon/PUBLIC (RLS los limita; suelen venir de los permisos por defecto de Supabase)',
         coalesce(string_agg(distinct g.grantee || ':' || g.tbl, ', '), '')
  from grants g join exp_tables e on e.name = g.tbl and e.area = 'base' where g.grantee in ('anon', 'PUBLIC')
  union all
  select case when count(*) = 0 then 'ok' else 'aviso' end,
         'Tablas base: permisos extra de authenticated (TRUNCATE/REFERENCES/TRIGGER o escritura en price_cache)',
         coalesce(string_agg(g.priv || ':' || g.tbl, ', '), '')
  from grants g join exp_tables e on e.name = g.tbl and e.area = 'base'
  where g.grantee = 'authenticated' and not exists (select 1 from exp_grants x where x.tbl = g.tbl and x.priv = g.priv)
  -- ---------- Funciones
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Funciones esperadas presentes y sin sobrecargas',
         coalesce(string_agg(x.name || ' (' || x.n || ')', ', '), '')
  from (select e.name, (select count(*) from fns f where f.name = e.name) as n
        from (select name from exp_rpc union all select name from exp_internal union all select name from exp_base_fn) e) x
  where x.n <> 1
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Sin funciones SECURITY DEFINER no esperadas en public',
         coalesce(string_agg(f.name, ', '), '')
  from fns f where f.secdef and f.name not in (select name from exp_rpc union all select name from exp_internal union all select name from exp_base_fn)
  union all
  select case when count(*) = 0 then 'ok' else 'aviso' end, 'Sin otras funciones no esperadas en public',
         coalesce(string_agg(f.name, ', '), '')
  from fns f where not f.secdef and f.name not in (select name from exp_rpc union all select name from exp_internal union all select name from exp_base_fn)
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'RPC de Play: SECURITY DEFINER, search_path vacío, authenticated sí, anon no',
         coalesce(string_agg(f.name, ', '), '')
  from fns f join exp_rpc e on e.name = f.name
  where not f.secdef or f.cfg <> 'search_path=""' or not f.auth_x or f.anon_x
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Funciones internas y game_maintenance no ejecutables por anon ni authenticated',
         coalesce(string_agg(f.name, ', '), '')
  from fns f join exp_internal e on e.name = f.name where f.anon_x or f.auth_x
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Funciones de Play con search_path vacío',
         coalesce(string_agg(f.name, ', '), '')
  from fns f join exp_internal e on e.name = f.name where f.cfg <> 'search_path=""'
  union all
  select case when count(*) = 0 then 'ok' else 'error' end, 'Ninguna SECURITY DEFINER invocable por anon (salvo triggers)',
         coalesce(string_agg(f.name, ', '), '')
  from fns f where f.secdef and f.anon_x and not f.is_trigger
  union all
  select case when count(*) = 0 then 'ok' else 'aviso' end,
         'SECURITY DEFINER de la base: trigger ejecutable por anon o search_path no vacío (no invocable por la API)',
         coalesce(string_agg(f.name || ' [' || f.cfg || ']', ', '), '')
  from fns f join exp_base_fn e on e.name = f.name where f.secdef and (f.anon_x or f.cfg <> 'search_path=""')
  -- ---------- Realtime, versión y migraciones
  union all
  select case when to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null and to_regprocedure('realtime.topic()') is not null
              then 'ok' else 'error' end, 'realtime.send y realtime.topic disponibles', ''
  union all
  select case when current_setting('server_version_num')::int >= 150000 then 'ok' else 'error' end,
         'PostgreSQL 15 o superior', current_setting('server_version')
  union all
  select case when h.versions is null then 'aviso'
              when h.versions = (select string_agg(v, ',' order by v) from exp_versions) then 'ok'
              else 'error' end,
         'Historial de migraciones', coalesce(h.versions, 'la tabla de historial no existe todavía')
  from hist h
  union all
  select case when to_regclass('riftvault_env.marker') is not null then 'ok' else 'aviso' end,
         'Marca de staging (riftvault_env.marker)',
         case when to_regclass('riftvault_env.marker') is not null then 'presente' else 'ausente: ver docs/staging-play.md' end
  union all
  select 'aviso', 'pg_cron (opcional, informativo)',
         coalesce((select 'instalado ' || extversion from pg_extension where extname = 'pg_cron'), 'no instalado')
  union all
  select 'aviso', 'Comprobaciones fuera de SQL',
         'Realtime "solo canales privados" y la configuración de Auth se revisan en el panel (docs/staging-play.md)'
)
select severity, chk as check, detail
from checks
order by case severity when 'error' then 0 when 'aviso' then 1 else 2 end, chk

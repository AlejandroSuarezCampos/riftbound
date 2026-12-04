# Riftvault Play — mesas multijugador

Riftvault Play es una mesa virtual **manual** para jugar a Riftbound con amigos en salas privadas. Cada jugador mueve sus propias cartas como en una mesa física, y el servidor guarda el estado y decide qué información ve cada jugador.

**No aplica las reglas del juego.** No calcula maná ni puntos, no decide quién gana y no impide jugadas ilegales.

> **Estado: desactivado por defecto** (`VITE_ENABLE_TABLE=false`). Con el flag apagado, el código de la mesa ni siquiera entra en el bundle publicado.
>
> Riot Games **no ha aprobado** esta funcionalidad. No la actives en un despliegue público hasta revisar la sección [Cumplimiento](#cumplimiento-de-las-políticas-de-riot).

## Funcionalidades

**Salas**
- Salas privadas con un código de invitación de 8 caracteres. El alfabeto no incluye caracteres ambiguos (`0/O`, `1/I`).
- Enlace de invitación que rellena el código (`#/jugar?codigo=…`).
- Lista de tus salas abiertas.

**Lobby**
- Asientos y equipos.
- Modos 1v1, todos contra todos (3–4 jugadores) y 2v2.
- Número de campos de batalla en el centro (1–6).
- Mazo: se guarda una copia del mazo en el momento de elegirlo.
- Estado "listo" y presencia en línea.
- El anfitrión puede expulsar jugadores, cederle el anfitrión a otro, cambiar la configuración y empezar la partida.

**Mesa**
- Zonas de Riftbound:
  - Ocultas: mazo y mazo de runas.
  - Visibles solo para su dueño: mano, campos de batalla y banquillo.
  - Públicas: leyenda, campeón, base, runas, pila de descarte y destierro.
  - Compartida: el campo central.
- Gestos:
  - Arrastrar y soltar, con ratón o táctil.
  - Doble clic para girar/enderezar.
  - Pulsación larga o clic derecho para abrir el menú.
  - En el móvil, «tocar para mover».
- Sobre las cartas:
  - Girar y enderezar.
  - Boca arriba o boca abajo.
  - Revelar a todos o a un jugador, y ocultar.
  - Contadores.
  - Apilar y separar.
- Sobre los mazos:
  - Robar N cartas, barajar (en el servidor), mirar las N de arriba y buscar.
  - Mulligan manual.
- Otras herramientas:
  - Dados d6 y d20 y moneda, tirados en el servidor.
  - Marcador manual (cada jugador lo edita a mano).
  - Selección múltiple y atajos de teclado (Esc, G, Ctrl+Z).
- Historial público de acciones.
- Deshacer conservador: solo la última acción de la sala, y solo si es tuya y se puede deshacer.
- Reconexión y persistencia: la partida sigue tras recargar o perder la red.
- Expulsar en plena partida: las cartas del expulsado salen del campo compartido a su descarte (queda en el historial).
- Accesibilidad: lo que hacen los demás se anuncia a los lectores de pantalla.

## Arquitectura

```
Navegador (React)                      Supabase
─────────────────                      ────────────────────────────────────────────
src/game/core/api.ts ── RPC ─────────▶ game_* (SECURITY DEFINER, search_path = '')
                                        │  bloquea la sala (FOR UPDATE), valida y escribe
                                        │  en tablas game_* (RLS activo, sin privilegios
                                        │  para anon/authenticated)
src/game/core/hooks.ts ◀─ Realtime ──── realtime.send(...) privado, canal game:<sala>
   'delta' { v }   ← aviso: "la mesa va por la versión v" (sin datos)
   'lobby' { lv }  ← aviso: "algo cambió en el lobby" (sin datos)
   presencia       ← quién está conectado
        │
        └── game_sync(sala, desde) ──▶ zonas cambiadas, ya filtradas para ESE jugador
```

Hay dos migraciones, que se aplican en orden:
- `20261203000000_play.sql` crea la mesa.
- `20261204000000_play_fixes.sql` recoge las correcciones de la auditoría. Solo redefine funciones y añade otras nuevas; no borra datos.

**Servidor autoritativo.**
- Los clientes nunca leen ni escriben las tablas `game_*` directamente. Todo pasa por funciones `game_*`, que:
  - comprueban `auth.uid()`;
  - comprueban que el usuario es miembro de la sala, y su papel de anfitrión o de dueño de la carta cuando la acción lo requiere;
  - aplican límites de uso:
    - 60 acciones cada 10 s por jugador;
    - 8 intentos fallidos de unirse cada 15 min;
    - 3 salas abiertas por anfitrión.
- Cada acción:
  - lleva un `client_action_id`, de modo que los reintentos devuelven el mismo resultado;
  - incrementa la versión de la sala.
- Barajar, deshacer y mulligan **exigen** `expected_version`: sin ella responden `version_required`.
- Deshacer indica además qué acción deshace (`of`). Si ya no es la última, falla con `undo_state_changed` en vez de deshacer otra.
- Los errores siempre son códigos `game:*`. Nunca se devuelve el error crudo de PostgreSQL.
- Una sala que no existe y una sala ajena dan el mismo error (`not_member`).

**Privacidad.**
- Cada carta tiene `face_up` y `known_to uuid[]`. La vista de cada jugador se calcula en el servidor:
  - Las cartas ocultas de zonas privadas no se envían: solo se envía el número de cartas.
  - Las cartas boca abajo en zonas públicas se envían sin identidad.
- Regla de los ids: un id que un rival ha visto asociado a una carta nunca reaparece en una carta que ese rival no puede conocer. Para cumplirla, el id se regenera:
  - al barajar;
  - al ponerse boca abajo, o cuando alguien que la conocía deja de conocerla;
  - al cambiar de zona quedando oculta para alguien. La excepción es pasar boca abajo de una zona pública a otra, porque los demás la ven moverse igual que en una mesa física;
  - **al deshacer**: toda carta que vuelve a un estado oculto recibe un id nuevo. Cubierto en `tests/play/privacy-ids.test.ts`.

**Realtime.**
- Todo se emite con `realtime.send(..., private => true)` al canal `game:<sala>`.
- Solo los miembros activos pueden escucharlo, por la política RLS de `realtime.messages` con `game_topic_allowed()`. Los clientes solo pueden publicar presencia.
- Los eventos **no llevan datos de la mesa**, solo la versión. El cliente nunca los aplica: como mucho le hacen pedir `game_sync`.
- Por eso, aunque alguien consiguiera inyectar un mensaje falso, no podría imponer ningún estado. Lo peor que provoca es una sincronización de más.
- Se envía un aviso por acción, sea cual sea el número de jugadores (ver Rendimiento).

**Cliente.**
- `src/game/core/tableState.ts` guarda una versión por zona.
- Las respuestas a tus propias acciones y las de `game_sync` solo sustituyen zonas más antiguas.
- `useTable` sincroniza en estos casos:
  - al recibir un aviso;
  - al detectar un hueco de versiones durante 1 s;
  - cada 15 s, por si se perdió el último aviso;
  - al reconectar y al volver a la pestaña.
- `src/game/core/actFlow.ts` gestiona los reintentos:
  - **Errores de red:** se repite con el mismo id de acción. Si el servidor ya la aplicó, devuelve el resultado guardado en lugar de repetirla.
  - **Conflicto de versión:** el servidor no aplicó nada. Se sincroniza y se repite con la versión nueva, como mucho 3 veces, y solo si la acción sigue teniendo sentido. En deshacer, la acción a deshacer tiene que seguir siendo la misma.

**Organización del código.**
- `src/game/core`: núcleo genérico.
- `src/game/table`: tablero genérico.
- `src/game/riftbound/layout.ts`: el diseño concreto de Riftbound.
- `src/game/pages`: pantallas.

**Lo que queda igual.** Todo lo demás de Riftvault no cambia:
- La mesa se carga con `lazy()` y solo si `PLAY_ENABLED`.
- Las migraciones solo añaden objetos nuevos.

## Configuración de Supabase

1. **Aplica las migraciones** en orden, después de `20261202000000_init.sql`:
   - `20261203000000_play.sql`
   - `20261204000000_play_fixes.sql`

   Puedes hacerlo de dos maneras:
   - **SQL Editor:** pega cada archivo y ejecútalo.
   - **CLI:**
     ```bash
     supabase link --project-ref <ref>
     ```
     ```bash
     supabase db push
     ```

   Hazlo primero en un proyecto de pruebas.
2. **Realtime → Settings:** desactiva *Allow public access*, para que solo se acepten canales privados.

   Comprobado en local:
   - un canal público con el mismo nombre no recibe los mensajes privados;
   - los broadcasts de clientes no llegan a los canales privados, ni por WebSocket ni por la API HTTP, vengan de miembros o de intrusos.

   Desactivarlo es una defensa más. No hay que mantener ningún canal público.
3. **Comprueba que no se ha concedido nada de más.** La consulta debe devolver 0 filas:
   ```sql
   select grantee, table_name from information_schema.role_table_grants
   where table_name like 'game\_%' and grantee in ('anon','authenticated');
   ```
4. **Mantenimiento periódico (recomendado).** Activa la extensión *pg_cron* en Database → Extensions y programa la tarea una vez:
   ```sql
   select cron.schedule('riftvault-play-maintenance', '17 * * * *', 'select public.game_maintenance()');
   ```
   `game_maintenance()` no es ejecutable desde la API y devuelve un resumen con lo que ha hecho. Sin pg_cron, las salas inactivas se siguen cerrando cuando alguien crea una sala o se une, pero no se borra nada.
5. **Cuota de Realtime.** El plan gratuito de Supabase limita los mensajes por segundo; en local, el límite del tenant de desarrollo dio `too_many_requests`. Con un aviso por acción, 8 jugadores a un ritmo muy superior al de una partida real no lo alcanzan (ver Rendimiento). Revisa la cuota del plan antes de abrir la mesa a más partidas simultáneas.

### Política de retención (`game_maintenance`)

| Datos | Se conservan | Qué pasa después |
|---|---|---|
| Sala en lobby sin actividad | 24 h | pasa a `closed` |
| Partida sin actividad | 14 días | pasa a `closed` |
| Partida terminada | 3 días | pasa a `closed` |
| Datos privados para deshacer (`game_actions.inverse`) y copia de los mazos (`game_decks`) | mientras la partida está en juego | se borran al terminar o cerrarse la partida |
| Sala cerrada (cartas, jugadores, historial) | 30 días desde el cierre | se borra del todo |
| Intentos de unirse con código | 1 día | se borran |
| `game_snapshots` | ya no se generan | se vacían |

Nunca toca salas en lobby ni partidas activas. Si una sala está bloqueada por una acción en curso, no espera (`SKIP LOCKED`): la procesa en la siguiente ejecución.

## Variables de entorno

| Variable | Valor | Notas |
|---|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | las de siempre | La mesa no funciona en modo local: necesita Supabase. |
| `VITE_ENABLE_TABLE` | `false` (por defecto) | Con `true` aparece «Jugar» en la navegación. |

El workflow `Deploy` **no** pasa `VITE_ENABLE_TABLE`, así que la web publicada se compila con la mesa desactivada.

Para activarla habría que añadir la variable al workflow a propósito. Hazlo solo con la autorización correspondiente (ver Cumplimiento).

## Pruebas

Requisitos:
- Docker y la CLI de Supabase, para la base de datos local.
- Chromium y Playwright, para las pruebas E2E.

1. Arranca Supabase en local y exporta sus variables:
   ```bash
   supabase start
   ```
   ```bash
   eval "$(supabase status -o env | sed 's/^/export /')"
   ```
2. Reinicia la base de datos local y apunta las variables de prueba a ella:
   ```bash
   supabase db reset
   ```
   ```bash
   export SUPABASE_TEST_URL=$API_URL SUPABASE_TEST_ANON_KEY=$ANON_KEY SUPABASE_TEST_DB_URL=$DB_URL
   ```

   > Justo después de `supabase db reset`, Realtime tarda unos segundos en volver a aceptar canales privados: las suscripciones dan `CHANNEL_ERROR`. Espera unos 20 s antes de lanzar las pruebas. El cliente lo resuelve solo, porque reintenta la suscripción a los 4 s.
3. Lanza las pruebas unitarias (estado de la mesa, reintentos y códigos):
   ```bash
   npm test
   ```
4. Lanza las pruebas de integración: servidor, privacidad de ids, Realtime, correcciones de la auditoría y mantenimiento.
   ```bash
   npm run test:play
   ```
5. Lanza la prueba de carga (opcional, unos 2 min):
   ```bash
   LOAD_SECONDS=60 npm run test:load
   ```
6. Para las pruebas E2E con la mesa activada, compila con la mesa encendida y sirve la web:
   ```bash
   VITE_SUPABASE_URL=$API_URL VITE_SUPABASE_ANON_KEY=$ANON_KEY VITE_ENABLE_TABLE=true npm run build
   ```
   ```bash
   npx vite preview --port 4173
   ```
7. Con la web servida, lanza las pruebas E2E. Usan 4 navegadores, dos de ellos emulando móviles:
   ```bash
   E2E_APP_URL=http://127.0.0.1:4173/ npm run test:e2e
   ```
8. Para la prueba de regresión con la mesa desactivada, compila sin `VITE_ENABLE_TABLE`, sírvela y lanza:
   ```bash
   E2E_APP_URL=http://127.0.0.1:4173/ node tests/e2e/regression.e2e.cjs
   ```

Las pruebas crean usuarios de prueba con `signUp`. **Nunca** las lances contra el proyecto de producción.

## Rendimiento (prueba de carga local)

El escenario son 2 partidas de 4 jugadores, es decir, 8 clientes simulados (`tests/load/play.load.test.ts`). Cada uno tiene su propia sesión y su propio canal Realtime, y usa el mismo código de sincronización que el navegador. Datos medidos el 2026-12-04 con Supabase local (Docker) en una máquina de 4 núcleos; **no es un proyecto alojado**.

| Escenario | Acciones/s | `game_act` p50 / p99 | `game_sync` p50 / p99 | Propagación a los demás p50 / p99 / máx. | Divergencias al final |
|---|---|---|---|---|---|
| 60 s, una acción por jugador cada ~0,6 s | 12,9 | 8 / 22 ms | 4 / 9 ms | 5 / 10 / 22 ms | 0 |
| 30 s de estrés, una acción cada ~0,15 s | 47 | 7 / 24 ms | 4 / 11 ms | 5 ms / 4,0 s / 5,8 s | 0 |

- **Cuello de botella encontrado y corregido.** Con un aviso por jugador (4 por acción), Realtime local respondía `too_many_requests` y perdía alrededor del 5 % de los avisos. La propagación llegaba a 6 s, hasta que el cliente detectaba el hueco. Ahora se envía un aviso por acción a la sala: 0 avisos perdidos en el escenario de 60 s.
- **En el escenario de estrés:**
  - El limitador del servidor (60 acciones cada 10 s por jugador) rechaza las ráfagas, por diseño.
  - Realtime local vuelve a su límite de mensajes. Algunos avisos se pierden y esas actualizaciones tardan hasta unos 4 s, el tiempo que el cliente necesita para detectar el hueco y sincronizar.
  - Aun así, todos los clientes acaban idénticos al servidor.
- Una partida real va muy por debajo del primer escenario: pocas acciones por minuto y jugador.

## Checklist de despliegue

1. [ ] Revisar y aprobar la rama (las pruebas de arriba pasan, `npm run lint` y `npm run build` están limpios).
2. [ ] Aplicar las dos migraciones en un proyecto Supabase de **pruebas**.
   - [ ] Repetir allí las pruebas de integración, las E2E y la de carga.
   - [ ] Comprobar en particular `tests/play/realtime-security.test.ts` con *Allow public access* desactivado.
3. [ ] Aplicar las migraciones en producción (SQL Editor o `supabase db push`). Son aditivas.
4. [ ] Realtime → desactivar *Allow public access*.
5. [ ] Comprobar que no hay permisos sobre las tablas `game_*` (consulta de arriba).
6. [ ] Activar pg_cron y programar `game_maintenance()`.
7. [ ] Hacer merge a `main` con `VITE_ENABLE_TABLE` sin definir. La web publicada no debe cambiar.
8. [ ] **Solo con la autorización de Riot** (ver abajo): añadir `VITE_ENABLE_TABLE: 'true'` al paso de build del workflow y desplegar.
9. [ ] Vigilar los logs de Supabase durante los primeros días: errores `game:*` y `too_many_requests` de Realtime.

**Marcha atrás:** quitar el flag y volver a desplegar oculta la mesa. Los datos se quedan en las tablas `game_*` y no afectan al resto de la app.

## Cumplimiento de las políticas de Riot

Decisiones de diseño tomadas para ajustarse a lo que se conoce de las políticas de Riot. No se han podido leer las páginas oficiales desde el entorno de desarrollo, así que **hay que verificarlas**:
- **Sin automatización de reglas.** No hay validación de jugadas, ni fases o turnos forzados, ni cálculo de recursos o de puntuación. El marcador es manual.
- **Sin emparejamiento ni rankings.** Solo hay salas privadas con código: no hay ELO, estadísticas de victorias ni datos de *meta*.
- **No es oficial.** La aplicación muestra el aviso «no afiliado ni respaldado por Riot Games; esta función no ha sido aprobada por Riot Games».
- **No hay monetización** asociada.

Pendiente antes de activar la mesa en público:
- Leer las políticas vigentes de Riot: https://developer.riotgames.com/docs/riftbound y https://developer.riotgames.com/policies/riftbound. Desde el entorno de desarrollo no se pudieron abrir (el dominio no está permitido en su red).
- Solicitar la aprobación o licencia que corresponda, si se exige.
- Revisar el origen de imágenes y textos. El catálogo actual de Riftvault:
  - enlaza imágenes de los CDN de Riot y TCGplayer;
  - toma los textos de TCGplayer.

  Si las políticas exigen usar solo los recursos de la API oficial, habrá que cambiar las fuentes.
- Valorar si el marcador manual o el simulador de mulligan del Tapete existente cuentan como un «tracker» digital.

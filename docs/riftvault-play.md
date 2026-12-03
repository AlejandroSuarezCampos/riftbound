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

## Arquitectura

```
Navegador (React)                      Supabase
─────────────────                      ────────────────────────────────────────────
src/game/core/api.ts ── RPC ─────────▶ game_* (SECURITY DEFINER, search_path = '')
                                        │  bloquea la sala (FOR UPDATE), valida y escribe
                                        │  en tablas game_* (RLS activo, sin privilegios
                                        │  para anon/authenticated)
src/game/core/hooks.ts ◀─ Realtime ──── realtime.send(...) privado
   canal game:<sala>:<yo>  ← delta con las zonas filtradas para ESE jugador
   canal game:<sala>       ← aviso "lobby" sin datos + presencia
```

**Servidor autoritativo.** La migración `supabase/migrations/20261203000000_play.sql` sigue estas reglas:
- Los clientes nunca leen ni escriben las tablas `game_*` directamente. Todo pasa por funciones `game_*`, que:
  - comprueban `auth.uid()`;
  - comprueban que el usuario es miembro de la sala, y su papel de anfitrión o de dueño de la carta cuando la acción lo requiere;
  - aplican límites de uso:
    - 60 acciones cada 10 s;
    - 8 intentos fallidos de unirse cada 15 min;
    - 3 salas abiertas por anfitrión.
- Cada acción:
  - lleva un `client_action_id`, de modo que los reintentos devuelven el mismo resultado;
  - incrementa la versión de la sala.
- Barajar, deshacer y mulligan exigen además `expected_version`.

**Privacidad.**
- Cada carta tiene `face_up` y `known_to uuid[]`. La vista de cada jugador se calcula en el servidor:
  - Las cartas ocultas de zonas privadas no se envían: solo se envía el número de cartas.
  - Las cartas boca abajo en zonas públicas se envían sin identidad.
- Para que una carta no se pueda seguir por su id, el id se regenera:
  - al barajar;
  - cuando una carta sale de una zona pública hacia una que no lo es;
  - cuando se reduce quién la conoce.
- Los canales de Realtime son privados. La política RLS de `realtime.messages`, mediante `game_topic_allowed()`, solo deja que cada jugador reciba su propio canal. Los clientes solo pueden enviar presencia.

**Cliente.**
- `src/game/core/tableState.ts` aplica los deltas por zona.
- Si detecta un hueco de versiones, `useTable` vuelve a pedir la vista completa (`game_get_view`).
- También la vuelve a pedir al recuperar la conexión o volver a la pestaña.

**Organización del código.**
- `src/game/core`: núcleo genérico.
- `src/game/table`: tablero genérico.
- `src/game/riftbound/layout.ts`: el diseño concreto de Riftbound.
- `src/game/pages`: pantallas.

**Lo que queda igual.** Todo lo demás de Riftvault no cambia:
- La mesa se carga con `lazy()` y solo si `PLAY_ENABLED`.
- La migración solo añade objetos nuevos.

## Configuración de Supabase

1. **Aplica la migración** `supabase/migrations/20261203000000_play.sql` después de `20261202000000_init.sql`. Puedes hacerlo de dos maneras:
   - **SQL Editor:** pega el archivo y ejecútalo.
   - **CLI:**
     ```bash
     supabase link --project-ref <ref>
     ```
     ```bash
     supabase db push
     ```

   Hazlo primero en un proyecto de pruebas. La migración no modifica ni borra tablas existentes.
2. **Realtime → Settings:** desactiva *Allow public access*. Así solo se aceptan canales privados y la autorización la deciden siempre las políticas RLS.

   Aunque no lo desactives, el servidor nunca emite a canales públicos: todo lo envía con `realtime.send(..., private => true)`.
3. **Comprueba que no se ha concedido nada de más:**
   ```sql
   select grantee, table_name from information_schema.role_table_grants
   where table_name like 'game\_%' and grantee in ('anon','authenticated');
   ```
   Debe devolver 0 filas.
4. **Limpieza:** no necesita cron. Las salas inactivas pasan a `closed` sin borrar datos cada vez que alguien crea una sala o se une a una:
   - en el lobby, tras más de 24 h;
   - en juego, tras más de 14 días;
   - terminadas, tras más de 3 días.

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
2. Para las pruebas de integración y la de limpieza, reinicia la base de datos local y apunta las variables de prueba a ella:
   ```bash
   supabase db reset
   ```
   ```bash
   export SUPABASE_TEST_URL=$API_URL SUPABASE_TEST_ANON_KEY=$ANON_KEY SUPABASE_TEST_DB_URL=$DB_URL
   ```
3. Lanza las pruebas unitarias:
   ```bash
   npm test
   ```
4. Lanza las pruebas de integración (29 pruebas de servidor, privacidad y concurrencia, más la de limpieza):
   ```bash
   npm run test:play
   ```
5. Para las pruebas E2E con la mesa activada, compila con la mesa encendida y sirve la web:
   ```bash
   VITE_SUPABASE_URL=$API_URL VITE_SUPABASE_ANON_KEY=$ANON_KEY VITE_ENABLE_TABLE=true npm run build
   ```
   ```bash
   npx vite preview --port 4173
   ```
6. Con la web servida, lanza las pruebas E2E. Usan 4 navegadores, dos de ellos emulando móviles:
   ```bash
   E2E_APP_URL=http://127.0.0.1:4173/ npm run test:e2e
   ```
7. Para la prueba de regresión con la mesa desactivada, compila sin `VITE_ENABLE_TABLE`, sírvela y lanza:
   ```bash
   E2E_APP_URL=http://127.0.0.1:4173/ node tests/e2e/regression.e2e.cjs
   ```

Las pruebas crean usuarios de prueba con `signUp`. **Nunca** las lances contra el proyecto de producción.

## Checklist de despliegue

1. [ ] Revisar y aprobar la rama (las pruebas de arriba pasan, `npm run lint` y `npm run build` están limpios).
2. [ ] Aplicar la migración en un proyecto Supabase de **pruebas** y repetir las pruebas E2E contra él.
3. [ ] Aplicar la migración en producción (SQL Editor o `supabase db push`). Es aditiva.
4. [ ] Realtime → desactivar *Allow public access*.
5. [ ] Comprobar que no hay permisos sobre las tablas `game_*` (consulta de arriba).
6. [ ] Hacer merge a `main` con `VITE_ENABLE_TABLE` sin definir. La web publicada no debe cambiar.
7. [ ] **Solo con la autorización de Riot** (ver abajo): añadir `VITE_ENABLE_TABLE: 'true'` al paso de build del workflow y desplegar.
8. [ ] Vigilar los logs de Supabase (errores `game:*`) durante los primeros días.

**Marcha atrás:** quitar el flag y volver a desplegar oculta la mesa. Los datos se quedan en las tablas `game_*` y no afectan al resto de la app.

## Cumplimiento de las políticas de Riot

Decisiones de diseño tomadas para ajustarse a lo que se conoce de las políticas de Riot. No se han podido leer las páginas oficiales desde el entorno de desarrollo, así que **hay que verificarlas**:
- **Sin automatización de reglas.** No hay validación de jugadas, ni fases o turnos forzados, ni cálculo de recursos o de puntuación. El marcador es manual.
- **Sin emparejamiento ni rankings.** Solo hay salas privadas con código: no hay ELO, estadísticas de victorias ni datos de *meta*.
- **No es oficial.** La aplicación muestra el aviso «no afiliado ni respaldado por Riot Games; esta función no ha sido aprobada por Riot Games».
- **No hay monetización** asociada.

Pendiente antes de activar la mesa en público:
- Leer las políticas vigentes para desarrolladores y para juegos de mesa (*tabletop*) de Riot en developer.riotgames.com.
- Solicitar la aprobación o licencia que corresponda, si se exige.
- Revisar el origen de imágenes y textos. El catálogo actual de Riftvault:
  - enlaza imágenes de los CDN de Riot y TCGplayer;
  - toma los textos de TCGplayer.

  Si las políticas exigen usar solo los recursos de la API oficial, habrá que cambiar las fuentes.
- Valorar si el marcador manual o el simulador de mulligan del Tapete existente cuentan como un «tracker» digital.

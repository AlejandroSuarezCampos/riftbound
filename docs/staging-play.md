# Riftvault Play — procedimiento de staging

Entorno de pruebas **independiente** para validar Riftvault Play con Supabase alojado. Nada de este
procedimiento toca producción ni activa la mesa públicamente.

Cada paso lleva una etiqueta:

- 🟢 **LECTURA**: no cambia nada.
- 🔴 **ESCRITURA**: cambia el proyecto de staging. Exige confirmación explícita con el ref del proyecto.
- ✋ **MANUAL**: lo haces tú en el panel de Supabase.

## 0. Reglas y herramientas

- Un proyecto de Supabase **propio** para staging. Nunca el de producción.
- Credenciales distintas de las de producción, guardadas **fuera del repositorio** y nunca
  pegadas en un chat.
- Las migraciones se aplican con la **CLI oficial** (`supabase db push`), a través de
  `scripts/staging/push-migrations.mjs`. Este script comprueba el destino y el estado antes y
  después de aplicar, y aborta ante cualquier cosa inesperada. **No hace falta ningún token
  personal de Supabase.**
- Necesitas en tu equipo:
  - Node 20 o superior.
  - `psql`: en macOS, `brew install libpq`; en Debian/Ubuntu, `apt install postgresql-client`.
  - La CLI de Supabase 2.x, en la versión con la que se han probado los scripts:
    `npm install -g supabase@2.122.1`. Si no está en el `PATH`, indica su ruta en `SUPABASE_CLI`.
    No ejecutes `supabase login`, `link` ni `init`: no hacen falta, y `login` crea un token con
    acceso a todos tus proyectos.
- Las pruebas de Realtime, de carga y de navegador usan WebSocket. Ejecútalas desde tu equipo:
  los contenedores en la nube de Claude Code no admiten WebSocket ni conexiones TCP a Postgres.
- **Sin nada instalado (o en Windows)**: usa un **GitHub Codespace** de la rama de trabajo
  (**Code → Codespaces → ⋯ → New with options**, máquina de 2 núcleos). Es un Linux en el
  navegador, donde funcionan todos los pasos de esta guía. Instala `psql` con
  `sudo apt-get update && sudo apt-get install -y postgresql-client`. Al terminar, borra el
  codespace: contiene la contraseña de staging.

### Protecciones automáticas (no se pueden desactivar)

| Dónde | Qué comprueba |
|---|---|
| `push-migrations.mjs` | El ref sale del host **y** del usuario de `STAGING_DB_URL`, y debe coincidir con `STAGING_PROJECT_REF` y con `--confirm-ref`. `PROD_PROJECT_REFS` es obligatorio y ese ref no puede estar en la lista. Solo se puede marcar como staging un proyecto **vacío** (0 usuarios, 0 tablas, sin migraciones). `push` exige la marca. Detecta historial divergente, fuera de orden o modificado (por SHA-256). Todas las lecturas son de solo lectura y se validan estrictamente. Después de aplicar, verifica el historial y ejecuta `verify.sql`. |
| Pruebas vitest y E2E | Un destino remoto solo se admite como `https://<ref>.supabase.co`, y con `STAGING_PROJECT_REF` y `PROD_PROJECT_REFS`. Rechazan claves secretas, de servicio o de otro proyecto, y dominios de correo reales. `SUPABASE_TEST_DB_URL` solo puede ser local. Si algo falla, **abortan** antes de cualquier petición; no se limitan a omitir pruebas. |
| E2E | La app tiene que servirse en local y su bundle tiene que apuntar exactamente al Supabase de la prueba. |

## 1. ✋ Crear el proyecto (plan gratuito)

1. En supabase.com: **New project**, organización personal, plan **Free**, nombre
   `riftvault-staging`, región europea y una contraseña de base de datos **nueva** (32 caracteres o
   más, solo letras y números: irá dentro de una URL).
   - *Enable Data API*: **activado**.
   - *Grant API access to new tables automatically*: **desactivado**. Las migraciones conceden los
     permisos necesarios de forma explícita.
   - *Enable automatic RLS*: **desactivado**. Las migraciones ya activan RLS en todas las tablas, y
     esa opción añade una función que `verify.sql` marca como no esperada.
   - No conectes GitHub: las migraciones solo se aplican con el apartado 4.
2. El plan gratuito admite 2 proyectos activos por organización y pausa los que pasan 7 días sin
   uso. Las cuotas exactas están en la página de precios vigente; la carga prevista (2 partidas,
   8 usuarios) queda muy por debajo.
3. No actives complementos de pago (compute, PITR, dominios personalizados…).
4. Anota el **ref** del proyecto de staging (los 20 caracteres de la URL del panel,
   `/project/<ref>`) y el ref de producción.

## 2. ✋ Configuración en el panel (solo en el proyecto de staging)

Los nombres de los menús pueden variar; comprueba siempre que estás en `riftvault-staging`.

- **Authentication → Sign In / Providers → Email**: desactiva *Confirm email*. Así las pruebas
  no envían correos: el SMTP incluido tiene un límite muy bajo y los rebotes pueden bloquearlo.
  Deja *Allow new users to sign up* activado, y desactivados el acceso anónimo y los demás
  proveedores.
- **Authentication → URL configuration**: Site URL = `http://localhost:4173`; Redirect URLs =
  `http://localhost:4173/` y `http://127.0.0.1:4173/`, sin comodines ni direcciones públicas.
- **Authentication → Rate limits**: no lo cambies todavía. Se sube justo antes de las pruebas
  (apartado 5) y se restaura al terminar.
- **Realtime → Settings**: desactiva *Allow public access* (solo canales privados).
- **Database → Extensions → pg_cron**: opcional y sin coste (apartado 6).

## 3. Credenciales: dos archivos separados

**a) Administración** (migraciones y limpieza). Contiene la contraseña de la base de datos y se
guarda **fuera del repositorio**, por ejemplo en `~/.config/riftvault/staging-admin.env`
(`chmod 600`):

```
STAGING_DB_URL=postgresql://postgres.<ref>:<contraseña>@aws-0-<región>.pooler.supabase.com:5432/postgres
STAGING_PROJECT_REF=<ref de staging>
PROD_PROJECT_REFS=<ref de producción>
```

Copia la cadena del panel (**Connect → Session pooler**, puerto **5432**). Si la contraseña tiene
símbolos, deben ir codificados en la URL (`@` → `%40`…). No se admiten el pooler de transacciones
(puerto 6543) ni otros hosts. Este archivo **no** se carga nunca en la shell de las pruebas ni de
la build.

**b) Pruebas y build** en `.env.staging.local` (ignorado por Git por `*.local`). Solo contiene
valores públicos:

```
VITE_SUPABASE_URL=https://<ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<clave publishable o anon de STAGING>
VITE_ENABLE_TABLE=true
SUPABASE_TEST_URL=https://<ref>.supabase.co
SUPABASE_TEST_ANON_KEY=<la misma clave pública>
SUPABASE_TEST_EMAIL_DOMAIN=example.com
STAGING_PROJECT_REF=<ref de staging>
PROD_PROJECT_REFS=<ref de producción>
```

`VITE_ENABLE_TABLE=true` solo hace falta para las pruebas en navegador; hasta entonces puede quedarse en
`false`. Solo está en este archivo, que solo se usa con `--mode staging`. Nunca
pongas aquí la clave `service_role` / `sb_secret_`, la contraseña de la base de datos ni un
token personal.

Para que cada orden use solo el archivo que le toca:

```bash
admin() { (set -a; . ~/.config/riftvault/staging-admin.env; set +a; node scripts/staging/push-migrations.mjs "$@"); }
stg()   { (set -a; . ./.env.staging.local; set +a; "$@"); }
```

Las dos funciones abren una subshell, así que las variables no quedan cargadas en tu terminal.

## 4. Migraciones

| Paso | Tipo | Orden |
|---|---|---|
| 1. Ver el destino y el estado | 🟢 | `admin status` |
| 2. Marcar el proyecto vacío como staging (solo la primera vez) | 🔴 | `admin init-marker --confirm-ref=<ref>` |
| 3. Ver el plan | 🟢 | `admin status` |
| 4. Aplicar las migraciones pendientes | 🔴 | `admin push --confirm-ref=<ref>` |
| 5. Verificar el esquema | 🟢 | `admin verify` |

- `init-marker` crea el esquema `riftvault_env`: la marca de staging y la tabla de hashes de las
  migraciones aplicadas. Ni `anon` ni `authenticated` tienen acceso a él.
- `push`:
  1. Ejecuta `supabase db push --dry-run`.
  2. Comprueba que nada ha cambiado mientras tanto.
  3. Ejecuta `supabase db push`, sin `--include-all`, `--include-seed` ni `--include-roles`.
  4. Registra los hashes de lo aplicado.
  5. Comprueba que el historial coincide exactamente con `supabase/migrations`.
  6. Ejecuta `verify.sql`.
- La CLI aplica cada migración en una transacción junto con su registro. Comprobado con la CLI
  2.122.1: una migración que falla no deja ni objetos ni registro. Si fallan varias, las
  anteriores al fallo quedan registradas con su hash y el script aborta.
- Si `status` o `push` indican historial divergente, fuera de orden, modificado o sin hash, **no**
  lo «repares» a mano para seguir: averigua primero cómo se llegó a ese estado.
- `verify.sql` también se puede ejecutar a mano en modo de solo lectura (🟢):

  ```bash
  (set -a; . ~/.config/riftvault/staging-admin.env; set +a; PGOPTIONS='-c default_transaction_read_only=on' psql "$STAGING_DB_URL" -X -v ON_ERROR_STOP=1 -f scripts/staging/verify.sql)
  ```

  Las filas `error` bloquean. Las filas `aviso` son informativas, por ejemplo los permisos por
  defecto de Supabase sobre tablas anteriores a Play, o pg_cron no instalado.

## 5. Pruebas (desde tu equipo o un codespace)

Antes de empezar (✋): ejecuta `npm ci` y, en **Authentication → Rate limits**, sube a **1500** solo
el límite de *sign-ups (email/phone), sign-ins (OTP, magic link), recovery…* (por defecto, 30 cada
5 minutos). La suite crea unos 100 usuarios. **Vuelve a ponerlo en 30 al terminar.**

| Prueba | Tipo | Orden |
|---|---|---|
| RPC, privacidad, permisos y regresiones | 🔴 crea usuarios de prueba | `stg npx vitest run tests/play` |
| Carga (2 partidas × 4 jugadores) | 🔴 | `stg env LOAD_TEST=1 LOAD_SECONDS=60 npx vitest run tests/load --silent=false` |
| Build de staging | 🟢 local | `stg npx vite build --mode staging --outDir dist-staging` |
| Comprobar que la build apunta a staging | 🟢 | `grep -l "<ref>.supabase.co" dist-staging/assets/*.js` |
| Servirla en local | 🟢 | `npx vite preview --outDir dist-staging --port 4173` |
| Navegador (otra terminal) | 🔴 | `stg env E2E_APP_URL=http://127.0.0.1:4173/ node tests/e2e/play.e2e.cjs` |

- `--mode staging` hace que Vite cargue `.env.staging.local`. Vite también carga `.env` y
  `.env.local`, pero `.env.staging.local` tiene prioridad. Si faltara `VITE_SUPABASE_URL` en él,
  la build usaría otro valor: la prueba E2E lo detecta y aborta.
- `dist-staging/` está en `.gitignore`. Es solo para servirla en local: no la publiques en GitHub
  Pages.
- La primera conexión Realtime de un proyecto recién creado o inactivo puede fallar una vez
  (`CHANNEL_ERROR`). La app lo reintenta sola; en las pruebas, repite solo la que haya fallado y no
  la des por buena si vuelve a fallar.
- En staging, los canales públicos deben rechazarse (*Allow public access* desactivado): la prueba A1
  falla si el servidor los acepta.
- `tests/play/cleanup.test.ts` y la prueba B2 necesitan `SUPABASE_TEST_DB_URL`, que solo se admite
  en local. Contra staging se omiten.

## 6. ✋ Mantenimiento (opcional, 🔴)

Con pg_cron activado, en el editor SQL del proyecto de **staging**:

```sql
select cron.schedule('riftvault-play-maintenance', '17 * * * *', 'select public.game_maintenance()');
```

Sin pg_cron, la limpieza que se ejecuta al crear salas (`_game_cleanup`) sigue funcionando.
`game_maintenance()` añade el cierre periódico de salas inactivas y la purga de partidas antiguas
(30 días por defecto).

## 7. Limpieza de usuarios de prueba

| Paso | Tipo | Orden |
|---|---|---|
| Contar | 🟢 | `admin test-users` |
| Borrar | 🔴 | `admin clean-test-users --confirm-ref=<ref> --confirm-count=<N>` |

- Solo funciona en el proyecto con la marca de staging.
- Borra únicamente los correos de dominios reservados (`*.local`, `*.test`, `example.com`…), y en
  cascada sus salas, partidas, mazos y colecciones.
- `N` tiene que ser exactamente el número que muestra `test-users`. Si en el momento de borrar no
  coincide, la sentencia se revierte entera y no se borra nada.
- Los demás usuarios no se tocan; el script comprueba después que su número no ha cambiado.

## 8. Al terminar: revocar credenciales ✋

1. **Contraseña de la base de datos de staging**: en el panel del proyecto de staging,
   **Project Settings → Database → Reset database password**. La cadena de
   `staging-admin.env` deja de valer: bórrala o actualízala.
2. **Token personal**: este procedimiento no usa ninguno. Si creaste uno para una versión anterior,
   revócalo en **Account → Access Tokens → Revoke**. Esos tokens dan acceso a todos tus proyectos,
   producción incluida.
3. **Clave publishable de staging**: es pública por diseño. Si quieres invalidarla, crea una nueva
   en **Project Settings → API Keys** y elimina la anterior.
4. Si no vas a seguir usando staging, pausa o elimina el proyecto desde el panel.
5. Vuelve a dejar el límite de altas de Auth en 30 (apartado 5).
6. Si usaste un codespace, bórralo en `https://github.com/codespaces`.

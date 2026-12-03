# Riftvault

Web para organizar tu colección de **Riftbound**, saber lo que vale (carta a carta y en total) y gestionar tus mazos. Diseño minimalista con tema claro/oscuro automático según el sistema.

## Qué incluye

- **Catálogo completo**: 2.119 cartas en 22 colecciones: Origins, Proving Grounds, Spiritforged, Unleashed, Vendetta, Radiance, Legacy, promos de Nexus Night de cada expansión, Project K, Prize Wall, Best Of, jueces, Arcane Box Set, Worlds Bundle 2025/2026, Lunar Revel, Gift of the Rift, Secret Garden, T1 Worlds Champion, K/DA Couture, tokens… Incluye variantes (alternate art, overnumbered, signature, metal).
- **Colección** con detalle por copia: cantidad, idioma, foil, estado (MT…PO), ubicación (caja/carpeta), notas, precio de compra y precio manual.
  - **Entrada rápida** para el bulk: escribe, `Enter` y siguiente. `3 jinx` añade 3 copias, `⇧ Enter` añade en foil y, con una colección elegida, puedes escribir solo el número (`45`).
  - Filtros, agrupar por colección o ubicación, selección múltiple (mover/borrar) y deshacer.
  - Importar y exportar en CSV o lista de texto, más la exportación de "cartas que me faltan".
- **Precios de Cardmarket**: mínimo, tendencia, medias de 7 y 30 días y foil. El valor de cada copia usa el **mínimo de Cardmarket en el idioma que registraste** (ver abajo). También hay precio total de la colección, precio de un set completo, lo que te cuesta completarlo, rentabilidad frente a lo que pagaste e histórico diario del valor.
- **Mazos**: leyenda, campeón elegido, mazo principal, campos de batalla, runas y banquillo.
  - Validación de las reglas de construcción: 40 cartas, 12 runas, 3 campos de batalla distintos, un máximo de 3 copias por nombre, identidad de dominios de la leyenda, máximo 3 Signature y que sean de su campeón.
  - Comparación con tu colección (qué te falta y cuánto cuesta) y lista de faltantes lista para pegar en la Wants de Cardmarket.
  - Estadísticas: curva de energía, dominios, tipos y runas.
  - Importar y exportar en texto.
- **Login** con email y contraseña, recuperación de contraseña y Google (opcional) mediante Supabase. Tus datos se sincronizan entre dispositivos.

## App en el móvil

Riftvault es una PWA: abre la web en el móvil y elige **Añadir a pantalla de inicio** (Safari → Compartir, o el menú de Chrome). Se abre a pantalla completa, con barra de pestañas, hojas que se cierran deslizando hacia abajo y funciona sin conexión con los últimos datos e imágenes vistos.

## Puesta en marcha

### 1. Supabase (login y base de datos, gratis)

1. Crea un proyecto en [supabase.com](https://supabase.com).
2. En **SQL Editor**, pega y ejecuta `supabase/migrations/20261202000000_init.sql`.
3. En **Authentication → URL Configuration**, pon como *Site URL* la URL donde publiques la web (p. ej. `https://<usuario>.github.io/riftbound/`) y añádela también en *Redirect URLs*.
4. (Opcional) **Authentication → Providers → Google** para entrar con Google.
5. Copia la **Project URL** y la **anon public key** (Project Settings → API).

### 2. Publicar en GitHub Pages

1. En el repo: **Settings → Pages → Source: GitHub Actions**.
2. **Settings → Secrets and variables → Actions → Variables**: crea `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` con los valores anteriores. La anon key está pensada para ser pública; la seguridad la dan las políticas RLS.
3. Haz merge a `main`. El workflow `Deploy` compila y publica la web, y la vuelve a publicar **cada día** con el catálogo y los precios de Cardmarket actualizados.

### 3. Precio mínimo por idioma (API de Cardmarket, opcional)

La guía de precios pública de Cardmarket solo trae el mínimo global, no el de cada idioma. Sin la API, la web usa ese mínimo global (y siempre puedes poner un precio manual a cualquier copia).

> A finales de 2026 Cardmarket **no acepta nuevas solicitudes de acceso a su API**. Si en el futuro las reabren, o ya tienes credenciales de una *Dedicated App*, se activa así:

```bash
supabase login
supabase link --project-ref <tu-ref>
supabase secrets set MKM_APP_TOKEN=... MKM_APP_SECRET=... MKM_ACCESS_TOKEN=... MKM_ACCESS_SECRET=...
supabase functions deploy cardmarket-prices
```

### Desarrollo local

```bash
npm install
cp .env.example .env.local   # opcional: sin estas variables funciona en "modo local" (datos en el navegador)
npm run dev
npm run data                 # descarga de nuevo el catálogo y los precios a public/data
```

## Riftvault Play (mesas multijugador, desactivado)

Mesa virtual **manual** para jugar en salas privadas con amigos. Incluye lobby, tablero interactivo y sincronización en tiempo real a través de Supabase.

No aplica las reglas del juego, y la información oculta solo la ve quien debe. Está **desactivada por defecto** (`VITE_ENABLE_TABLE=false`) y no ha sido aprobada por Riot Games.

Arquitectura, configuración, pruebas y checklist de despliegue: [docs/riftvault-play.md](docs/riftvault-play.md).

## Datos

- `scripts/build-data.mjs` une el catálogo público de **Cardmarket** (todas las cartas que se venden, promos incluidas, y su guía de precios diaria) con los datos de **TCGplayer** (vía tcgcsv.com: número, rareza, tipo, dominio, costes y texto) y las imágenes oficiales de **Riftcodex**.
- Las cartas que solo están en Cardmarket (p. ej. las de Legacy aún sin datos o algunas promos Project K) aparecen como "Versión N", con los datos de otra impresión de la misma carta.

Riftbound es una marca de Riot Games. Este proyecto no está afiliado a Riot Games ni a Cardmarket.

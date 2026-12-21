# Riftvault — plan de adaptación a la política de Riot para Riftbound

**Fuentes:**
- https://developer.riotgames.com/docs/riftbound
- https://developer.riotgames.com/policies/riftbound

Las dos páginas se leyeron completas el 21-12-2026. Las citas en inglés son literales.

**Alcance:** la aplicación principal Riftvault (catálogo, colección y constructor de mazos).
Riftvault Play queda **fuera**: sigue desactivada y no se activa sin aprobación expresa de Riot.
Este documento solo propone tareas: todavía no se ha cambiado el catálogo, las imágenes ni el
constructor de mazos.

## 1. Punto de partida

| Requisito de Riot | Estado actual de Riftvault | Cumple |
|---|---|---|
| *«you'll need either a written license from us or a valid App-specific API key»* | Sin registro ni clave | ❌ |
| *«If your product serves players, you must register it… regardless of whether or not your product uses official documented APIs»* | No registrado | ❌ |
| *«Your App may only use Riftbound assets (including cards) provided by the Riot API. No external or unofficial materials.»* | 2.119 cartas. Datos de TCGplayer (vía tcgcsv.com) y Riftcodex. Imágenes: 1.409 de `cmsassets.rgpub.io` (CDN de Riot, obtenidas a través de Riftcodex, no de la API) y 674 de la CDN de TCGplayer | ❌ |
| Texto oficial en inglés, o la traducción oficial de la API; una traducción propia solo junto al inglés | El texto de las cartas está en inglés (de TCGplayer, no de Riot); la interfaz está en español | ⚠️ (el origen no es oficial) |
| *«if your App offers a built-in deckbuilding function, it must enforce the official deckbuilding rules from the Riot API»* | Reglas fijas en `src/lib/deck.ts` (40/12/3/8, 3 copias, leyenda y campeón). El límite del banquillo es solo un aviso. Se pueden guardar mazos incompletos | ⚠️ |
| Frase literal de la sección 6 de «Legal Jibber Jabber» en un lugar claro | Hay un aviso parecido en Ajustes, pero no es la frase exigida | ❌ |
| No afirmar ni dar a entender respaldo de Riot | Ajustes y Play dicen que no hay afiliación | ✅ |
| Cartas en avance etiquetadas como no publicadas | No hay distinción | ⚠️ (depende de los datos) |
| Clave de API fuera del código (*«may not be included in your code»*), HTTPS, una clave por producto | No aplica todavía. Riftvault es una PWA estática: la clave solo podría usarse desde un servidor | — |
| Sin apuestas, sin datos que definan el metajuego, sin rankings | Cumple. Los precios de Cardmarket son valoración de colección, no datos de juego | ✅ |
| Monetización: nivel gratuito; contenido de pago solo si es «transformative» | Sin monetización | ✅ |
| *«Apps with a small, personal audience»* no se aprueban | Público reducido | ⚠️ riesgo para la aprobación |

## 2. Tareas, por prioridad

**Leyenda:** 🛠️ se puede preparar ya, sin publicar · 🔒 necesita registro, clave o respuesta de Riot.

### P1 — Registro y clave de API (condición para todo lo demás)
1. 🛠️ Preparar el expediente que pide la solicitud: nombre y contacto, descripción del caso de uso,
   demostración, flujo de usuario (alta, inicio de sesión, colección, mazos), dónde se distribuye,
   plataformas y una URL accesible. Puede ser un prototipo o maquetas si no es totalmente
   funcional. Riot pide ver el flujo completo.
2. 🛠️ Describir el producto como **biblioteca de cartas + constructor de mazos** (casos «approved»)
   con colección personal, y declarar con honestidad que la mesa existe pero está desactivada y no
   se publicará sin aprobación. Para esto sirve el borrador de consulta del informe de cumplimiento.
3. 🔒 Registrar el producto en el Developer Portal, solicitar la clave específica de la app y
   mantener actualizados su descripción y sus metadatos.
4. 🛠️ Diseñar cómo usar la clave sin exponerla: una función de servidor (por ejemplo, una Edge
   Function de Supabase) que consulte la API y genere `public/data/cards.json` o lo sirva con
   caché. La clave iría solo en los secretos del servidor y nunca en el bundle.
   🔒 Los detalles de la API (endpoints, límites, formato, idiomas) solo se conocerán tras el
   registro: no se implementa hasta entonces.

### P2 — Datos e imágenes solo de la API de Riot
5. 🛠️ Inventariar todo lo que depende de fuentes no autorizadas:
   - `scripts/build-data.mjs`: tcgcsv, la CDN de TCGplayer y Riftcodex;
   - los campos `img`, `text`, `rarity`, `num` y `tags` de `cards.json`;
   - los enlaces de compra de `CardDetail`.
6. 🛠️ Separar en el modelo de datos lo que viene de Riot (identidad, texto, arte, reglas) de lo que
   no son recursos de Riftbound: los precios de Cardmarket y TCGplayer y los enlaces de compra.
   🔒 Si Riot acepta que se muestren precios de mercado de terceros es una pregunta abierta
   (ver la consulta).
7. 🔒 Sustituir el origen del catálogo y de las imágenes por la API, mantener los identificadores de
   las colecciones y mazos ya guardados (tabla de correspondencias) y retirar las imágenes externas.
8. 🔒 Etiquetar las cartas en avance como *previewed and unreleased* si la API lo indica.

### P3 — Texto legal obligatorio
9. 🛠️ Añadir en un lugar claro y fácil de encontrar (pie de página y Ajustes) la frase literal:
   > Riftvault was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.

   Se puede añadir una traducción al español al lado, sin sustituir la frase original.
   Es un cambio pequeño que se puede preparar ya. 🔒 Por sí solo no da cumplimiento: hace falta
   además el registro.

### P4 — Reglas oficiales de construcción de mazos
10. 🛠️ Reunir las reglas oficiales vigentes y compararlas con `src/lib/deck.ts`: tamaños, copias
    por nombre, firma, banquillo y relación leyenda-campeón.
11. 🔒 Cargar las reglas desde la API (*«from the Riot API»*) en lugar de tenerlas fijas en el
    código. Habrá que preguntar si un mazo **borrador** incompleto puede guardarse mientras se
    construye, o si la app debe impedirlo. Hoy el banquillo por encima del límite es solo un aviso:
    pasarlo a error es preparable ya.
12. 🛠️ No introducir formatos personalizados, listas de prohibiciones ni cambios de equilibrio. Si
    algún día los hubiera, deben indicarse como no oficiales.

### P5 — Idioma
13. 🛠️ Mantener la interfaz en español y el texto de las cartas en inglés oficial.
    🔒 Si la API ofrece traducción oficial al español, se puede mostrar en su lugar. Si no la
    ofrece, una traducción propia solo puede mostrarse **junto** al inglés.

### P6 — RSO (Riot Sign-On)
14. Según la política, RSO es obligatorio para las apps que *«simulate or replicate Riftbound
    gameplay»*. Para catálogo, colección y mazos no aparece como obligatorio. Riftvault puede
    seguir con sus cuentas propias mientras Play no se publique.
    🔒 Hay que confirmarlo con Riot (está en la consulta). Si Play llegara a aprobarse, RSO
    sería obligatorio.

## 3. Qué no activar sin autorización de Riot
- Riftvault Play, **entera**: sincronización multijugador, cartas ocultas, historial, deshacer y
  marcadores. La política excluye *«standalone clients solely for Riftbound»* y espera que la
  partida manual viva en *«platforms broadly applicable to multiple games»*. Integrarla en
  Riftvault no lo resuelve, porque Riftvault también es solo de Riftbound.
- Cualquier monetización, anuncios incluidos.
- Estadísticas de partidas, porcentajes de victoria o de uso de cartas o mazos.
- Rankings, clasificaciones o emparejamiento.
- Nuevas fuentes de datos o imágenes que no sean la API.

## 4. Orden recomendado
1. Expediente y consulta a Riot (P1.1–P1.2) y la frase legal (P3). Se pueden preparar ya.
2. Registro y solicitud de clave (P1.3).
3. Con la clave y la documentación de la API: diseño del servidor (P1.4), migración del catálogo
   y las imágenes (P2), reglas de mazo desde la API (P4) e idioma (P5).
4. Play solo si Riot responde que el modelo es aprobable, y en las condiciones que indique.

Mientras no haya registro y clave, la app principal en producción sigue **fuera** de la política
por los puntos de la sección 1. Es un riesgo que ya existía antes de Riftvault Play.

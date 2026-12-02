// Supabase Edge Function: precio mínimo de Cardmarket por idioma (y foil).
//
// Cardmarket no publica el mínimo por idioma en su price guide público, así que esta
// función consulta la API oficial de Cardmarket (MKM API 2.0, OAuth 1.0) con tus
// credenciales de "Dedicated App" y guarda el resultado 24 h en public.price_cache.
//
// Secrets necesarios (supabase secrets set ...):
//   MKM_APP_TOKEN, MKM_APP_SECRET, MKM_ACCESS_TOKEN, MKM_ACCESS_SECRET
//
// POST { items: [{ cm: number, lang: "es", foil: boolean }], force?: boolean }
// → { configured: boolean, prices: { "<cm>|<lang>|<0|1>": { price, offers, fetched_at } } }

import { createClient } from 'npm:@supabase/supabase-js@2.49.4'

const LANG_IDS: Record<string, number> = {
  en: 1, fr: 2, de: 3, es: 4, it: 5, zh: 6, ja: 7, pt: 8, ru: 9, ko: 10, 'zh-tw': 11,
}
const TTL_MS = 24 * 60 * 60 * 1000
const MAX_LIVE = 40 // llamadas a Cardmarket por petición (límite diario de la API)

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const enc = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())

async function oauthHeader(method: string, url: string, query: Record<string, string>) {
  const appToken = Deno.env.get('MKM_APP_TOKEN')!
  const appSecret = Deno.env.get('MKM_APP_SECRET')!
  const accessToken = Deno.env.get('MKM_ACCESS_TOKEN') ?? ''
  const accessSecret = Deno.env.get('MKM_ACCESS_SECRET') ?? ''
  const oauth: Record<string, string> = {
    oauth_consumer_key: appToken,
    oauth_token: accessToken,
    oauth_nonce: crypto.randomUUID().replace(/-/g, ''),
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_version: '1.0',
  }
  const params = { ...oauth, ...query }
  const paramStr = Object.keys(params)
    .sort()
    .map((k) => `${enc(k)}=${enc(params[k])}`)
    .join('&')
  const base = `${method}&${enc(url)}&${enc(paramStr)}`
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`${enc(appSecret)}&${enc(accessSecret)}`),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(base))
  const b64 = btoa(String.fromCharCode(...new Uint8Array(sig)))
  const all = { realm: url, ...oauth, oauth_signature: b64 }
  return 'OAuth ' + Object.entries(all).map(([k, v]) => `${k}="${enc(v)}"`).join(', ')
}

async function fetchMin(cm: number, lang: string, foil: boolean) {
  const url = `https://api.cardmarket.com/ws/v2.0/output.json/articles/${cm}`
  const query: Record<string, string> = {
    idLanguage: String(LANG_IDS[lang] ?? 1),
    isFoil: foil ? 'true' : 'false',
    start: '0',
    maxResults: '100',
  }
  const qs = Object.entries(query).map(([k, v]) => `${k}=${enc(v)}`).join('&')
  const r = await fetch(`${url}?${qs}`, { headers: { Authorization: await oauthHeader('GET', url, query) } })
  if (r.status === 204) return { price: null, offers: 0 }
  if (!r.ok) throw new Error(`Cardmarket ${r.status}`)
  const data = await r.json()
  const arts: { price: number }[] = data.article ?? []
  const min = arts.reduce((m, a) => (m === null || a.price < m ? a.price : m), null as number | null)
  return { price: min, offers: arts.length }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

  try {
    const auth = req.headers.get('Authorization') ?? ''
    const userClient = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: auth } },
    })
    const { data: u } = await userClient.auth.getUser()
    if (!u?.user) return json({ error: 'No autenticado' }, 401)

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const configured = !!Deno.env.get('MKM_APP_TOKEN') && !!Deno.env.get('MKM_APP_SECRET')
    const body = await req.json()
    const items: { cm: number; lang: string; foil: boolean }[] = (body.items ?? []).slice(0, 400)
    const force = !!body.force
    const key = (i: { cm: number; lang: string; foil: boolean }) => `${i.cm}|${i.lang}|${i.foil ? 1 : 0}`

    const ids = [...new Set(items.map((i) => i.cm))]
    const { data: cached } = await admin.from('price_cache').select('*').in('cm_id', ids.length ? ids : [0])
    const prices: Record<string, { price: number | null; offers: number; fetched_at: string }> = {}
    for (const c of cached ?? []) prices[`${c.cm_id}|${c.lang}|${c.foil ? 1 : 0}`] = c

    if (configured) {
      const stale = items.filter((i) => {
        const c = prices[key(i)]
        return force || !c || Date.now() - new Date(c.fetched_at).getTime() > TTL_MS
      })
      const rows = []
      for (const i of stale.slice(0, MAX_LIVE)) {
        try {
          const r = await fetchMin(i.cm, i.lang, i.foil)
          const row = { cm_id: i.cm, lang: i.lang, foil: i.foil, price: r.price, offers: r.offers, fetched_at: new Date().toISOString() }
          rows.push(row)
          prices[key(i)] = row
        } catch (e) {
          console.error(i, e)
        }
      }
      if (rows.length) await admin.from('price_cache').upsert(rows)
      return json({ configured, prices, pending: Math.max(0, stale.length - MAX_LIVE) })
    }
    return json({ configured, prices, pending: 0 })
  } catch (e) {
    return json({ error: String(e) }, 500)
  }
})

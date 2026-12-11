// Intermediario de Olas Coruña para MeteoGalicia (MeteoSIX v5).
// Pide la previsión con la clave guardada como secreto METEOSIX_KEY y la devuelve a la app
// en formato compacto. La clave nunca sale de Cloudflare. Guarda la respuesta 30 minutos.
//
// Formato: {"at": "...", "beaches": {"orzan": {"port": "A Coruña", "h": {"2026-12-11T14": [ola_m, dir_ola, periodo, agua, temp, cielo, viento_kmh, dir_viento, marea_m]}}}}
// Diagnóstico: añade ?debug=1 a la dirección para ver qué responde MeteoGalicia (sin mostrar la clave).

const BASE = "https://servizos.meteogalicia.gal/apiv5/";
const ALLOWED_ORIGINS = ["https://rafamorant00.github.io"];
// id, lat, lon, orientación (hacia el mar). Debe coincidir con BEACHES de index.html
const BEACHES = [
  ["orzan", 43.3717, -8.4050, 330], ["riazor", 43.3672, -8.4128, 320], ["matadero", 43.3745, -8.4005, 340],
  ["sanamaro", 43.3850, -8.4040, 10], ["bastiagueiro", 43.3430, -8.3610, 15], ["lorbe", 43.3935, -8.2905, 20],
  ["sabon", 43.3260, -8.5060, 340], ["barranan", 43.3150, -8.5680, 330], ["caion", 43.3170, -8.6080, 305],
  ["baldaio", 43.2990, -8.6760, 335], ["razo", 43.2960, -8.7050, 320], ["doninos", 43.4940, -8.3170, 280],
  ["sanxurxo", 43.5280, -8.3050, 290], ["ponzos", 43.5550, -8.2550, 300], ["frouxeira", 43.6080, -8.1620, 330],
  ["pantin", 43.6370, -8.1080, 315],
];
const FIELDS = ["significative_wave_height", "mean_wave_direction", "relative_peak_period", "sea_water_temperature", "temperature", "sky_state", "wind"];

const offshore = (lat, lon, face) => { const r = face * Math.PI / 180; return [+(lat + Math.cos(r) * 0.02).toFixed(4), +(lon + Math.sin(r) * 0.028).toFixed(4)]; };
const ymd = d => d.toISOString().slice(0, 10);

async function call(op, params, key, log) {
  const q = Object.entries({ ...params, API_KEY: key }).map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%2C/g, ",").replace(/%3B/g, ";").replace(/%3A/g, ":")}`).join("&");
  try {
    const r = await fetch(BASE + op + "?" + q, { headers: { "Accept": "application/json", "User-Agent": "Mozilla/5.0 olas-coruna/1.0" } });
    const body = await r.text();
    let data = null; try { data = JSON.parse(body); } catch (e) {}
    if (!r.ok || !data || !Array.isArray(data.features)) { log.push(`${op}: HTTP ${r.status}: ${body.slice(0, 300).split(key).join("***")}`); return null; }
    log.push(`${op}: OK, ${data.features.length} puntos`);
    return data;
  } catch (e) { log.push(`${op}: error ${String(e).split(key).join("***")}`); return null; }
}

async function build(key, log) {
  const now = new Date(), end = new Date(now.getTime() + 6 * 864e5);
  const off = BEACHES.map(([, la, lo, f]) => offshore(la, lo, f)).map(([la, lo]) => `${lo},${la}`).join(";");
  const on = BEACHES.map(([, la, lo]) => `${lo},${la}`).join(";");
  const [num, tides] = await Promise.all([
    call("getNumericForecastInfo", { coords: off, variables: FIELDS.join(","), lang: "es", format: "application/json" }, key, log),
    call("getTidesInfo", { coords: on, startTime: ymd(now) + "T00:00:00", endTime: ymd(end) + "T23:59:59", lang: "es", format: "application/json" }, key, log),
  ]);
  if (!num && !tides) return null;
  const out = { at: new Date().toISOString(), beaches: {} };
  BEACHES.forEach(([id], i) => {
    const h = {}; const slot = k => (h[k] ||= [null, null, null, null, null, null, null, null, null]);
    const f = num && num.features[i];
    if (f) for (const d of (f.properties?.days || [])) for (const v of (d.variables || [])) for (const x of (v.values || [])) {
      const k = (x.timeInstant || "").slice(0, 13); if (!k) continue;
      if (v.name === "wind") { if (x.moduleValue != null && x.moduleValue >= 0) { const s = slot(k); s[6] = Math.round(x.moduleValue * 10) / 10; s[7] = Math.round(x.directionValue || 0); } }
      else { const idx = FIELDS.indexOf(v.name); const val = x.value; if (idx < 0 || val == null || (typeof val === "number" && val < -90)) continue; slot(k)[idx] = typeof val === "number" ? Math.round(val * 100) / 100 : val; }
    }
    let port = null; const t = tides && tides.features[i];
    if (t) { const p = t.properties || {}; port = (p.port && p.port.name) || (p.referencePort && p.referencePort.name) || null;
      for (const d of (p.days || [])) for (const v of (d.variables || [])) for (const x of (v.values || [])) {
        const ti = x.timeInstant || ""; if (ti.slice(14, 16) === "00" && x.height != null) slot(ti.slice(0, 13))[8] = Math.round(x.height * 100) / 100; } }
    out.beaches[id] = { port, h };
  });
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), origin = request.headers.get("Origin") || "";
    const cors = { "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0], "Vary": "Origin", "Content-Type": "application/json; charset=utf-8" };
    if (request.method === "OPTIONS") return new Response(null, { headers: { ...cors, "Access-Control-Allow-Methods": "GET" } });
    const key = (env.METEOSIX_KEY || "").trim();
    if (!key) return new Response(JSON.stringify({ error: "Falta el secreto METEOSIX_KEY en el Worker" }), { status: 500, headers: cors });
    const log = [];
    if (url.searchParams.has("debug")) { await build(key, log); return new Response(JSON.stringify({ log }, null, 1), { headers: cors }); }
    const cache = caches.default, ck = new Request("https://olas-cache/m6");
    const hit = await cache.match(ck);
    if (hit) return new Response(hit.body, { headers: cors });
    const data = await build(key, log);
    if (!data) return new Response(JSON.stringify({ error: "MeteoGalicia no responde", log }), { status: 502, headers: cors });
    const body = JSON.stringify(data);
    ctx.waitUntil(cache.put(ck, new Response(body, { headers: { "Cache-Control": "max-age=1800" } })));
    return new Response(body, { headers: cors });
  },
};

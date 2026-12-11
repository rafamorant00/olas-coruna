"""Descarga la previsión de MeteoGalicia (MeteoSIX v5) para las playas y la guarda en data/m6.json.

Se ejecuta en GitHub Actions: la clave va en el secreto METEOSIX_KEY y nunca llega al navegador.
Formato de salida (compacto):
  {"at": "...", "beaches": {"orzan": {"port": "A Coruña", "h": {"2026-12-11T14": [ola_m, dir_ola, periodo, agua, temp, cielo, viento_kmh, dir_viento, marea_m]}}}}
"""
import json, os, sys, urllib.parse, urllib.request, urllib.error, math
from datetime import datetime, timedelta, timezone

BASE = "https://servizos.meteogalicia.gal/apiv5/"
# id, lat, lon, orientación (hacia el mar). Debe coincidir con BEACHES de index.html
BEACHES = [
    ("orzan", 43.3717, -8.4050, 330), ("riazor", 43.3672, -8.4128, 320), ("matadero", 43.3745, -8.4005, 340),
    ("sanamaro", 43.3850, -8.4040, 10), ("bastiagueiro", 43.3430, -8.3610, 15), ("lorbe", 43.3935, -8.2905, 20),
    ("sabon", 43.3260, -8.5060, 340), ("barranan", 43.3150, -8.5680, 330), ("caion", 43.3170, -8.6080, 305),
    ("baldaio", 43.2990, -8.6760, 335), ("razo", 43.2960, -8.7050, 320), ("doninos", 43.4940, -8.3170, 280),
    ("sanxurxo", 43.5280, -8.3050, 290), ("ponzos", 43.5550, -8.2550, 300), ("frouxeira", 43.6080, -8.1620, 330),
    ("pantin", 43.6370, -8.1080, 315),
]
FIELDS = ["significative_wave_height", "mean_wave_direction", "relative_peak_period", "sea_water_temperature", "temperature", "sky_state", "wind"]


def offshore(lat, lon, face):
    r = math.radians(face)
    return round(lat + math.cos(r) * 0.02, 4), round(lon + math.sin(r) * 0.028, 4)


def get(op, params, key):
    q = urllib.parse.urlencode({**params, "API_KEY": key}, safe=",;:")
    url = BASE + op + "?" + q
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) olas-coruna/1.0", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        print(f"{op}: HTTP {e.code}: {body[:400].replace(key, '***')}")
        return None
    except Exception as e:  # red, timeout...
        print(f"{op}: error {type(e).__name__}: {str(e).replace(key, '***')}")
        return None
    try:
        data = json.loads(body)
    except ValueError:
        print(f"{op}: respuesta no JSON: {body[:400].replace(key, '***')}")
        return None
    if not isinstance(data, dict) or "features" not in data:
        print(f"{op}: respuesta sin datos: {json.dumps(data)[:400].replace(key, '***')}")
        return None
    print(f"{op}: OK, {len(data['features'])} puntos")
    return data


def hour_key(ti):
    return ti[:13] if ti else None


def main():
    key = os.environ.get("METEOSIX_KEY", "").strip()
    if not key:
        print("Falta la clave: añade el secreto METEOSIX_KEY en Settings > Secrets and variables > Actions.")
        return 1
    now = datetime.now(timezone(timedelta(hours=1)))
    end = now + timedelta(days=6)
    off = ";".join(f"{lon},{lat}" for lat, lon in (offshore(la, lo, f) for _, la, lo, f in BEACHES))
    on = ";".join(f"{lo},{la}" for _, la, lo, _ in BEACHES)
    num = get("getNumericForecastInfo", {"coords": off, "variables": ",".join(FIELDS), "lang": "es", "format": "application/json"}, key)
    tides = get("getTidesInfo", {"coords": on, "startTime": now.strftime("%Y-%m-%dT00:00:00"), "endTime": end.strftime("%Y-%m-%dT23:59:59"), "lang": "es", "format": "application/json"}, key)
    if not num and not tides:
        # Diagnóstico: una petición mínima para saber si falla la clave, el formato o el acceso
        get("getNumericForecastInfo", {"coords": "-8.41,43.37"}, key)
        get("getNumericForecastInfo", {"coords": "-8.41,43.37", "format": "application/json"}, key)
        return 1
    out = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "beaches": {}}
    for i, (bid, *_rest) in enumerate(BEACHES):
        h = {}
        def slot(k):
            return h.setdefault(k, [None] * 9)
        if num and i < len(num["features"]):
            for d in num["features"][i].get("properties", {}).get("days", []):
                for v in d.get("variables", []):
                    name = v.get("name")
                    for x in v.get("values", []):
                        k = hour_key(x.get("timeInstant"))
                        if not k:
                            continue
                        if name == "wind":
                            if x.get("moduleValue") is not None and x["moduleValue"] >= 0:
                                s = slot(k); s[6] = round(x["moduleValue"], 1); s[7] = round(x.get("directionValue") or 0)
                        elif name in FIELDS:
                            val = x.get("value")
                            if val is None or (isinstance(val, (int, float)) and val < -90):
                                continue
                            idx = FIELDS.index(name)
                            slot(k)[idx] = round(val, 2) if isinstance(val, (int, float)) else val
        port = None
        if tides and i < len(tides["features"]):
            p = tides["features"][i].get("properties", {})
            port = (p.get("port") or {}).get("name") or (p.get("referencePort") or {}).get("name")
            for d in p.get("days", []):
                for v in d.get("variables", []):
                    for x in v.get("values", []):
                        ti = x.get("timeInstant") or ""
                        if ti[14:16] == "00" and x.get("height") is not None:
                            slot(hour_key(ti))[8] = round(x["height"], 2)
        out["beaches"][bid] = {"port": port, "h": h}
    os.makedirs("data", exist_ok=True)
    with open("data/m6.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    n = sum(len(b["h"]) for b in out["beaches"].values())
    print(f"Guardado data/m6.json con {n} horas")
    return 0


if __name__ == "__main__":
    sys.exit(main())

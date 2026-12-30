export const METAR_DISCLAIMER = "Informational only. Not for flight planning or navigation; verify with official FAA/NWS sources.";
const AWC_UA = "FieldDataAPI/1.0 (ari.thread1@gmail.com)";

export function parseMetarParams(url: string): { error: string } | { error?: undefined; ids: string[]; includeTaf: boolean } {
  const params = new URL(url).searchParams;
  const raw = params.get("ids")?.trim();
  if (!raw) return { error: "ids is required: 1 to 10 comma-separated 4-character ICAO station IDs (e.g. KDEN,KJFK)." };
  const parts = raw.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const unique = [...new Set(parts)];
  if (unique.length < 1 || unique.length > 10) return { error: "Provide between 1 and 10 ICAO station IDs." };
  for (const id of unique) {
    if (!/^[A-Z0-9]{4}$/.test(id)) return { error: `Invalid ICAO station ID '${id}'. Expected 4 alphanumeric characters (e.g. KDEN).` };
  }
  const tafRaw = (params.get("taf") || "false").trim().toLowerCase();
  if (tafRaw !== "true" && tafRaw !== "false") return { error: "taf must be true or false." };
  return { ids: unique, includeTaf: tafRaw === "true" };
}

async function cachedJsonFetch(url: string, cacheKeyUrl: string): Promise<{ ok: true; data: unknown; cached: boolean } | { ok: false; status: number; message: string }> {
  const cache = typeof caches !== "undefined" ? (caches as any).default : null;
  if (cache) {
    try {
      const hit = await cache.match(cacheKeyUrl);
      if (hit) return { ok: true, data: await hit.json(), cached: true };
    } catch {}
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(url, { headers: { "User-Agent": AWC_UA, Accept: "application/json" }, signal: controller.signal });
    if (res.status === 204) return { ok: true, data: [], cached: false };
    if (!res.ok) return { ok: false, status: res.status, message: `AviationWeather returned HTTP ${res.status}` };
    const text = await res.text();
    const data = text.trim() ? JSON.parse(text) : [];
    if (cache) {
      try {
        await cache.put(cacheKeyUrl, new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=600" } }));
      } catch {}
    }
    return { ok: true, data, cached: false };
  } catch (err) {
    return { ok: false, status: 503, message: `AviationWeather request failed: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchMetarTaf(q: { ids: string[]; includeTaf: boolean }) {
  const idsStr = q.ids.join(",");
  const metarUrl = `https://aviationweather.gov/api/data/metar?ids=${encodeURIComponent(idsStr)}&format=json`;
  const metarRes = await cachedJsonFetch(metarUrl, `https://cache.internal/awc/metar/${idsStr}`);
  if (!metarRes.ok) {
    return { status: 503 as const, body: { error: "upstream_unavailable", message: `${metarRes.message}. Not charged.`, disclaimer: METAR_DISCLAIMER } };
  }

  const rawMetars = Array.isArray(metarRes.data) ? metarRes.data : [];
  const metars = rawMetars.map((m: any) => ({
    icao: m.icaoId ?? null,
    name: m.name ?? null,
    observed_at: m.reportTime ?? (m.obsTime ? new Date(m.obsTime * 1000).toISOString() : null),
    temp_c: m.temp ?? null,
    dewpoint_c: m.dewp ?? null,
    wind_dir_deg: m.wdir ?? null,
    wind_speed_kt: m.wspd ?? null,
    wind_gust_kt: m.wgst ?? null,
    visibility_sm: m.visib ?? null,
    altimeter_hpa: m.altim ?? null,
    flight_category: m.fltCat ?? null,
    weather: m.wxString ?? null,
    clouds: Array.isArray(m.clouds) ? m.clouds : [],
    raw_metar: m.rawOb ?? null,
  }));

  let tafs: any[] | undefined;
  if (q.includeTaf) {
    const tafUrl = `https://aviationweather.gov/api/data/taf?ids=${encodeURIComponent(idsStr)}&format=json`;
    const tafRes = await cachedJsonFetch(tafUrl, `https://cache.internal/awc/taf/${idsStr}`);
    if (!tafRes.ok) {
      return { status: 503 as const, body: { error: "upstream_unavailable", message: `TAF fetch failed: ${tafRes.message}. Not charged.`, disclaimer: METAR_DISCLAIMER } };
    }
    const rawTafs = Array.isArray(tafRes.data) ? tafRes.data : [];
    tafs = rawTafs.map((t: any) => ({
      icao: t.icaoId ?? null,
      issue_time: t.issueTime ?? null,
      valid_from: t.validTimeFrom ? new Date(t.validTimeFrom * 1000).toISOString() : null,
      valid_to: t.validTimeTo ? new Date(t.validTimeTo * 1000).toISOString() : null,
      raw_taf: t.rawTAF ?? null,
      forecasts: Array.isArray(t.fcsts) ? t.fcsts : [],
    }));
  }

  return {
    status: 200 as const,
    body: {
      requested_ids: q.ids,
      fetched_at: new Date().toISOString(),
      cached: metarRes.cached,
      count: metars.length,
      metars,
      ...(q.includeTaf ? { tafs: tafs ?? [] } : {}),
      source: "https://aviationweather.gov/api/data/metar",
      disclaimer: METAR_DISCLAIMER,
    },
  };
}

export function metarSample() {
  return {
    sample: true,
    requested_ids: ["KDEN", "KJFK"],
    metars: [
      {
        icao: "KDEN",
        name: "Denver Intl, CO, US",
        observed_at: "2026-12-30T08:53:00.000Z",
        temp_c: -1.1,
        dewpoint_c: -13.9,
        wind_dir_deg: 210,
        wind_speed_kt: 10,
        wind_gust_kt: null,
        visibility_sm: "10+",
        altimeter_hpa: 1010.6,
        flight_category: "VFR",
        weather: null,
        clouds: [],
        raw_metar: "METAR KDEN 300853Z 21010KT 10SM CLR M01/M14 A2984",
      },
      {
        icao: "KJFK",
        name: "New York/JF Kennedy Intl, NY, US",
        observed_at: "2026-12-30T08:51:00.000Z",
        temp_c: 1.7,
        dewpoint_c: 0.6,
        wind_dir_deg: 340,
        wind_speed_kt: 9,
        wind_gust_kt: null,
        visibility_sm: 6,
        altimeter_hpa: 1009.6,
        flight_category: "MVFR",
        weather: "-RA -SN BR",
        clouds: [{ cover: "BKN", base: 2200 }, { cover: "OVC", base: 2700 }],
        raw_metar: "METAR KJFK 300851Z 34009KT 6SM -RASN BR BKN022 OVC027 02/01 A2981",
      },
    ],
    paid_endpoint: "/v1/aviation/metar?ids=KDEN,KJFK&taf=false",
    price: "$0.002",
    disclaimer: METAR_DISCLAIMER,
  };
}

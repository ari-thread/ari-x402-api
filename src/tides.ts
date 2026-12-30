import stationsJson from "./data/noaa-tide-stations.json";

export const TIDES_DISCLAIMER = "Astronomical predictions only; weather can change actual water levels. Not for navigation.";
const NOAA_UA = "FieldDataAPI/1.0 (ari.thread1@gmail.com)";

type StationTuple = [string, string, string, number, number];
const STATIONS = stationsJson.stations as StationTuple[];
const STATION_BY_ID = new Map<string, StationTuple>(STATIONS.map((s) => [s[0], s]));

export interface TideStationInfo {
  id: string;
  name: string;
  state: string;
  lat: number;
  lon: number;
  distance_km?: number;
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function findNearestStation(lat: number, lon: number): TideStationInfo {
  let best = STATIONS[0];
  let bestDist = Infinity;
  for (const s of STATIONS) {
    const d = haversineKm(lat, lon, s[3], s[4]);
    if (d < bestDist) {
      bestDist = d;
      best = s;
    }
  }
  return { id: best[0], name: best[1], state: best[2], lat: best[3], lon: best[4], distance_km: Math.round(bestDist * 10) / 10 };
}

export function parseTidesParams(url: string): { error: string } | { error?: undefined; station: TideStationInfo; date: string; days: number } {
  const params = new URL(url).searchParams;
  const stationParam = params.get("station")?.trim();
  const latParam = params.get("lat")?.trim();
  const lonParam = params.get("lon")?.trim();

  let station: TideStationInfo;
  if (stationParam) {
    if (!/^[A-Za-z0-9]{4,12}$/.test(stationParam)) {
      return { error: "station must be a valid NOAA CO-OPS station ID (e.g. 8518750)" };
    }
    const found = STATION_BY_ID.get(stationParam);
    if (!found) return { error: `Unknown NOAA tide prediction station '${stationParam}'.` };
    station = { id: found[0], name: found[1], state: found[2], lat: found[3], lon: found[4] };
  } else if (latParam !== undefined && lonParam !== undefined && latParam !== "" && lonParam !== "") {
    const lat = Number(latParam);
    const lon = Number(lonParam);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) return { error: "lat must be a number between -90 and 90" };
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) return { error: "lon must be a number between -180 and 180" };
    station = findNearestStation(lat, lon);
  } else {
    return { error: "Provide either station=<NOAA_ID> (e.g. 8518750) or both lat and lon." };
  }

  const dateParam = params.get("date")?.trim();
  const todayUtc = new Date().toISOString().slice(0, 10);
  const date = dateParam || todayUtc;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    return { error: "date must be YYYY-MM-DD" };
  }

  const daysRaw = params.get("days");
  let days = 1;
  if (daysRaw !== null && daysRaw !== "") {
    if (!/^[0-9]+$/.test(daysRaw)) return { error: "days must be an integer from 1 to 7" };
    days = Number(daysRaw);
    if (days < 1 || days > 7) return { error: "days must be an integer from 1 to 7" };
  }

  return { station, date, days };
}

function addDaysYmd(ymd: string, delta: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export async function fetchTidePredictions(q: { station: TideStationInfo; date: string; days: number }) {
  const beginDate = q.date.replace(/-/g, "");
  const endDate = addDaysYmd(q.date, q.days - 1).replace(/-/g, "");
  const apiUrl = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?begin_date=${beginDate}&end_date=${endDate}&station=${encodeURIComponent(q.station.id)}&product=predictions&datum=MLLW&time_zone=lst_ldt&interval=hilo&units=english&format=json`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(apiUrl, { headers: { "User-Agent": NOAA_UA }, signal: controller.signal });
    if (!res.ok) {
      return { status: 503 as const, body: { error: "upstream_unavailable", message: `NOAA CO-OPS returned HTTP ${res.status}. Not charged.`, disclaimer: TIDES_DISCLAIMER } };
    }
    const data = await res.json() as { predictions?: { t: string; v: string; type: string }[]; error?: { message?: string } };
    if (data.error || !Array.isArray(data.predictions)) {
      return { status: 503 as const, body: { error: "upstream_error", message: data.error?.message || "NOAA CO-OPS returned no predictions. Not charged.", disclaimer: TIDES_DISCLAIMER } };
    }
    return {
      status: 200 as const,
      body: {
        station: q.station,
        date: q.date,
        days: q.days,
        datum: "MLLW",
        units: "feet",
        time_zone: "local station time (lst_ldt)",
        count: data.predictions.length,
        predictions: data.predictions.map((p) => ({
          t: p.t,
          v_ft: Number(p.v),
          type: p.type,
        })),
        source: "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter",
        station_catalog_count: STATIONS.length,
        disclaimer: TIDES_DISCLAIMER,
      },
    };
  } catch (err) {
    return { status: 503 as const, body: { error: "upstream_timeout", message: `NOAA CO-OPS request failed: ${err instanceof Error ? err.message : String(err)}. Not charged.`, disclaimer: TIDES_DISCLAIMER } };
  } finally {
    clearTimeout(timer);
  }
}

export function tideSample() {
  const s = STATION_BY_ID.get("8518750")!;
  return {
    sample: true,
    station_catalog_count: STATIONS.length,
    station: { id: s[0], name: s[1], state: s[2], lat: s[3], lon: s[4] },
    datum: "MLLW",
    units: "feet",
    time_zone: "local station time (lst_ldt)",
    predictions: [
      { t: "2026-12-30 01:11", v_ft: 4.605, type: "H" },
      { t: "2026-12-30 07:22", v_ft: 0.318, type: "L" },
      { t: "2026-12-30 13:24", v_ft: 4.305, type: "H" },
      { t: "2026-12-30 19:53", v_ft: -0.093, type: "L" },
    ],
    paid_endpoint: "/v1/tides?station=8518750&date=2026-12-30&days=1 (or ?lat=40.70&lon=-74.01)",
    price: "$0.002",
    disclaimer: TIDES_DISCLAIMER,
  };
}

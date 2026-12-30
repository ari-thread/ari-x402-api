export interface TfrArea {
  center?: { lat: number; lon: number };
  radius_nm?: number;
  altitude?: string;
}

export interface TfrRecord {
  notam_id: string;
  state: string;
  facility: string;
  type: string;
  description: string;
  mod_date: string | null;
  mod_abs_time: string | null;
  starts_utc: string | null;
  ends_utc: string | null;
  location: string | null;
  areas: TfrArea[];
  official_faa_url: string;
  first_seen_at: string;
  last_seen_at: string;
  expired_at: string | null;
  status: "active" | "expired";
}

export const TFR_DISCLAIMER = "Informational only. Not for flight planning; check the FAA before flying.";
export const TFR_MAX_STALE_SECONDS = 3 * 3600; // 3 hours
const FAA_UA = "FieldDataAPI/1.0 (ari.thread1@gmail.com)";

const MONTHS: Record<string, string> = {
  january: "01", february: "02", march: "03", april: "04", may: "05", june: "06",
  july: "07", august: "08", september: "09", october: "10", november: "11", december: "12",
};

export function faaDetailUrl(notamId: string): string {
  return `https://tfr.faa.gov/tfr3/?page=detail_${notamId.replace(/\//g, "_")}`;
}

export function normalizeNotamId(raw: string): string | null {
  const s = raw.trim().replace(/^FDC\s+/i, "").replace(/[-_]/g, "/");
  if (!/^[0-9]{1,3}\/[0-9]{3,6}$/.test(s)) return null;
  return s;
}

export function parseFaaUtcDate(text: string | null): string | null {
  if (!text) return null;
  const m = /([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\s+at\s+(\d{2})(\d{2})\s*UTC/i.exec(text);
  if (!m) return null;
  const mon = MONTHS[m[1].toLowerCase()];
  if (!mon) return null;
  return `${m[3]}-${mon}-${m[2].padStart(2, "0")}T${m[4]}:${m[5]}:00Z`;
}

function dmsToDecimal(deg: string, min: string, sec: string, hemi: string): number {
  const val = Number(deg) + Number(min) / 60 + Number(sec) / 3600;
  const sign = hemi === "S" || hemi === "W" ? -1 : 1;
  return Math.round(sign * val * 10000) / 10000;
}

export function parseTfrWebText(html: string): {
  location: string | null;
  starts_utc: string | null;
  ends_utc: string | null;
  areas: TfrArea[];
  plain_text: string;
} {
  const plain = html
    .replace(/&#xBA;|&#186;|&deg;|&ordm;/gi, "°")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const locMatch = /Location\s*:\s*(.+?)\s+(?:Beginning Date and Time|Issue Date|Ending Date and Time|Reason for NOTAM)\s*:/i.exec(plain);
  const startMatch = /Beginning Date and Time\s*:\s*(.+?)\s+(?:Ending Date and Time|Reason for NOTAM|Type)\s*:/i.exec(plain);
  const endMatch = /Ending Date and Time\s*:\s*(.+?)\s+(?:Reason for NOTAM|Type|Replaced NOTAM)\s*:/i.exec(plain);

  const areas: TfrArea[] = [];
  const areaBlocks = plain.split(/Airspace Definition\s*:/i).slice(1);
  for (const block of areaBlocks) {
    const snippet = block.slice(0, 700);
    const area: TfrArea = {};
    const coordMatch = /Latitude\s*:\s*(\d{1,3})[°º](\d{1,2})'(\d{1,2}(?:\.\d+)?)"([NS]),\s*Longitude\s*:\s*(\d{1,3})[°º](\d{1,2})'(\d{1,2}(?:\.\d+)?)"([EW])/i.exec(snippet);
    if (coordMatch) {
      area.center = {
        lat: dmsToDecimal(coordMatch[1], coordMatch[2], coordMatch[3], coordMatch[4].toUpperCase()),
        lon: dmsToDecimal(coordMatch[5], coordMatch[6], coordMatch[7], coordMatch[8].toUpperCase()),
      };
    }
    const radMatch = /Radius\s*:\s*(\d+(?:\.\d+)?)\s*nautical miles/i.exec(snippet);
    if (radMatch) area.radius_nm = Number(radMatch[1]);
    const altMatch = /Altitude\s*:\s*(.+?)(?:\s+Effective Date|\s+ENDSECTION|\s+Area\s+[A-Z]|$)/i.exec(snippet);
    if (altMatch) area.altitude = altMatch[1].trim().slice(0, 140);
    if (area.center || area.radius_nm !== undefined || area.altitude) areas.push(area);
  }

  return {
    location: locMatch ? locMatch[1].trim().slice(0, 200) : null,
    starts_utc: parseFaaUtcDate(startMatch ? startMatch[1] : null),
    ends_utc: parseFaaUtcDate(endMatch ? endMatch[1] : null),
    areas,
    plain_text: plain.slice(0, 4000),
  };
}

function simpleHash(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

interface RawFaaTfr {
  notam_id: string;
  facility?: string;
  state?: string;
  type?: string;
  description?: string;
  mod_date?: string;
  mod_abs_time?: string;
}

export interface RefreshSummary {
  ok: boolean;
  fetched_at: string;
  active_count: number;
  new_count: number;
  changed_count: number;
  expired_count: number;
  webtext_fetched: number;
  error?: string;
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 10000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { "User-Agent": FAA_UA }, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshTfrs(db: D1Database, maxWebTextFetches = 25): Promise<RefreshSummary> {
  const now = new Date().toISOString();
  let rawList: RawFaaTfr[];
  try {
    const data = await fetchJsonWithTimeout("https://tfr.faa.gov/tfrapi/getTfrList", 12000);
    if (!Array.isArray(data)) throw new Error("FAA getTfrList returned non-array");
    rawList = data.filter((x): x is RawFaaTfr => Boolean(x && typeof x === "object" && typeof (x as any).notam_id === "string"));
  } catch (err) {
    const msg = `Upstream fetch failed: ${err instanceof Error ? err.message : String(err)}`;
    await db.prepare("INSERT INTO tfr_refresh_log (fetched_at, ok, error) VALUES (?, 0, ?)").bind(now, msg).run();
    return { ok: false, fetched_at: now, active_count: 0, new_count: 0, changed_count: 0, expired_count: 0, webtext_fetched: 0, error: msg };
  }

  // Load existing active TFRs
  const existingRows = await db.prepare("SELECT notam_id, mod_abs_time, content_hash, status, raw_text, location, starts_utc, ends_utc, areas_json FROM tfrs").all<{
    notam_id: string; mod_abs_time: string | null; content_hash: string; status: string;
    raw_text: string | null; location: string | null; starts_utc: string | null; ends_utc: string | null; areas_json: string | null;
  }>();
  const existingMap = new Map<string, (typeof existingRows.results)[number]>();
  let prevActiveCount = 0;
  for (const r of existingRows.results || []) {
    existingMap.set(r.notam_id, r);
    if (r.status === "active") prevActiveCount++;
  }

  // Sanity guard: empty list or sudden >60% drop -> abort without recording mass expirations
  if (rawList.length === 0 || (prevActiveCount >= 10 && rawList.length < Math.floor(prevActiveCount * 0.4))) {
    const msg = `Sanity guard tripped: received ${rawList.length} TFRs vs ${prevActiveCount} previously active; skipping expiration`;
    await db.prepare("INSERT INTO tfr_refresh_log (fetched_at, ok, active_count, error) VALUES (?, 0, ?, ?)").bind(now, rawList.length, msg).run();
    return { ok: false, fetched_at: now, active_count: rawList.length, new_count: 0, changed_count: 0, expired_count: 0, webtext_fetched: 0, error: msg };
  }

  const seenIds = new Set<string>();
  let newCount = 0;
  let changedCount = 0;
  let webtextFetched = 0;

  for (const item of rawList) {
    const id = item.notam_id.trim();
    if (!id) continue;
    seenIds.add(id);
    const state = (item.state || "").trim().toUpperCase();
    const facility = (item.facility || "").trim().toUpperCase();
    const type = (item.type || "").trim().toUpperCase();
    const description = (item.description || "").trim();
    const modDate = item.mod_date ? String(item.mod_date).trim() : null;
    const modAbs = item.mod_abs_time ? String(item.mod_abs_time).trim() : null;
    const faaUrl = faaDetailUrl(id);

    const prev = existingMap.get(id);
    const listHash = simpleHash(JSON.stringify([id, state, facility, type, description, modDate, modAbs]));
    const needsDetail = (!prev || prev.content_hash !== listHash || !prev.raw_text) && webtextFetched < maxWebTextFetches;

    let location = prev?.location ?? null;
    let startsUtc = prev?.starts_utc ?? null;
    let endsUtc = prev?.ends_utc ?? null;
    let areasJson = prev?.areas_json ?? "[]";
    let rawText = prev?.raw_text ?? null;

    if (needsDetail) {
      try {
        webtextFetched++;
        const wt = await fetchJsonWithTimeout(`https://tfr.faa.gov/tfrapi/getWebText?notamId=${encodeURIComponent(id)}`, 8000);
        if (Array.isArray(wt) && wt[0] && typeof (wt[0] as any).text === "string") {
          const parsed = parseTfrWebText((wt[0] as any).text);
          location = parsed.location;
          startsUtc = parsed.starts_utc;
          endsUtc = parsed.ends_utc;
          areasJson = JSON.stringify(parsed.areas);
          rawText = parsed.plain_text;
        }
      } catch {
        // Keep list metadata; detail will be retried on next hourly cron
      }
    }

    if (!prev) {
      newCount++;
      await db.prepare(
        `INSERT INTO tfrs (notam_id, state, facility, type, description, mod_date, mod_abs_time, starts_utc, ends_utc, location, areas_json, raw_text, faa_url, first_seen_at, last_seen_at, expired_at, status, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'active', ?)`
      ).bind(id, state, facility, type, description, modDate, modAbs, startsUtc, endsUtc, location, areasJson, rawText, faaUrl, now, now, listHash).run();
      await db.prepare(
        `INSERT INTO tfr_versions (notam_id, observed_at, mod_date, content_hash, snapshot_json) VALUES (?, ?, ?, ?, ?)`
      ).bind(id, now, modDate, listHash, JSON.stringify({ notam_id: id, state, facility, type, description, mod_date: modDate, starts_utc: startsUtc, ends_utc: endsUtc, location, areas: JSON.parse(areasJson) })).run();
    } else if (prev.content_hash !== listHash || prev.status !== "active" || (rawText && !prev.raw_text)) {
      if (prev.content_hash !== listHash) changedCount++;
      await db.prepare(
        `UPDATE tfrs SET state=?, facility=?, type=?, description=?, mod_date=?, mod_abs_time=?, starts_utc=?, ends_utc=?, location=?, areas_json=?, raw_text=?, faa_url=?, last_seen_at=?, expired_at=NULL, status='active', content_hash=? WHERE notam_id=?`
      ).bind(state, facility, type, description, modDate, modAbs, startsUtc, endsUtc, location, areasJson, rawText, faaUrl, now, listHash, id).run();
      if (prev.content_hash !== listHash) {
        await db.prepare(
          `INSERT INTO tfr_versions (notam_id, observed_at, mod_date, content_hash, snapshot_json) VALUES (?, ?, ?, ?, ?)`
        ).bind(id, now, modDate, listHash, JSON.stringify({ notam_id: id, state, facility, type, description, mod_date: modDate, starts_utc: startsUtc, ends_utc: endsUtc, location, areas: JSON.parse(areasJson) })).run();
      }
    } else {
      await db.prepare("UPDATE tfrs SET last_seen_at=? WHERE notam_id=?").bind(now, id).run();
    }
  }

  // Mark missing previously-active TFRs as expired
  let expiredCount = 0;
  for (const [id, prev] of existingMap.entries()) {
    if (prev.status === "active" && !seenIds.has(id)) {
      expiredCount++;
      await db.prepare("UPDATE tfrs SET status='expired', expired_at=? WHERE notam_id=?").bind(now, id).run();
    }
  }

  await db.prepare(
    "INSERT INTO tfr_refresh_log (fetched_at, ok, active_count, new_count, changed_count, expired_count) VALUES (?, 1, ?, ?, ?, ?)"
  ).bind(now, seenIds.size, newCount, changedCount, expiredCount).run();

  return { ok: true, fetched_at: now, active_count: seenIds.size, new_count: newCount, changed_count: changedCount, expired_count: expiredCount, webtext_fetched: webtextFetched };
}

function rowToRecord(r: any): TfrRecord {
  let areas: TfrArea[] = [];
  try { areas = JSON.parse(r.areas_json || "[]"); } catch {}
  return {
    notam_id: r.notam_id,
    state: r.state || "",
    facility: r.facility || "",
    type: r.type || "",
    description: r.description || "",
    mod_date: r.mod_date ?? null,
    mod_abs_time: r.mod_abs_time ?? null,
    starts_utc: r.starts_utc ?? null,
    ends_utc: r.ends_utc ?? null,
    location: r.location ?? null,
    areas,
    official_faa_url: r.faa_url || faaDetailUrl(r.notam_id),
    first_seen_at: r.first_seen_at,
    last_seen_at: r.last_seen_at,
    expired_at: r.expired_at ?? null,
    status: r.status === "expired" ? "expired" : "active",
  };
}

export async function getFreshness(db: D1Database): Promise<{ ok: true; fetched_at: string; data_age_seconds: number; observed_since: string } | { ok: false; error: string; fetched_at: string | null; data_age_seconds: number | null }> {
  const lastOk = await db.prepare("SELECT fetched_at FROM tfr_refresh_log WHERE ok = 1 ORDER BY id DESC LIMIT 1").first<{ fetched_at: string }>();
  if (!lastOk?.fetched_at) {
    return { ok: false, error: "TFR snapshot store has not completed an initial refresh yet.", fetched_at: null, data_age_seconds: null };
  }
  const firstOk = await db.prepare("SELECT fetched_at FROM tfr_refresh_log WHERE ok = 1 ORDER BY id ASC LIMIT 1").first<{ fetched_at: string }>();
  const age = Math.max(0, Math.round((Date.now() - Date.parse(lastOk.fetched_at)) / 1000));
  if (age > TFR_MAX_STALE_SECONDS) {
    return { ok: false, error: `TFR snapshot data is stale (${age}s old; max ${TFR_MAX_STALE_SECONDS}s). Not charging.`, fetched_at: lastOk.fetched_at, data_age_seconds: age };
  }
  return { ok: true, fetched_at: lastOk.fetched_at, data_age_seconds: age, observed_since: firstOk?.fetched_at || lastOk.fetched_at };
}

export function validateTfrActiveParams(url: string): { error: string } | { error?: undefined; state?: string; type?: string } {
  const params = new URL(url).searchParams;
  const state = params.get("state")?.trim().toUpperCase();
  const type = params.get("type")?.trim().toUpperCase();
  if (state !== undefined && state !== "" && !/^[A-Z]{2}$/.test(state)) {
    return { error: "state must be a 2-letter US state code (e.g. CA, NV, OH)" };
  }
  if (type !== undefined && type !== "" && !/^[A-Z0-9 _-]{2,40}$/.test(type)) {
    return { error: "type must be a valid TFR type string (e.g. SECURITY, VIP, HAZARDS, SPECIAL)" };
  }
  return { state: state || undefined, type: type || undefined };
}

export function validateTfrHistoryParams(url: string): { error: string } | { error?: undefined; state?: string; type?: string; from?: string; to?: string; limit: number } {
  const base = validateTfrActiveParams(url);
  if (base.error !== undefined) return base;
  const params = new URL(url).searchParams;
  const from = params.get("from")?.trim() || undefined;
  const to = params.get("to")?.trim() || undefined;
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (from && !dateRe.test(from)) return { error: "from must be YYYY-MM-DD" };
  if (to && !dateRe.test(to)) return { error: "to must be YYYY-MM-DD" };
  if (from && to && from > to) return { error: "from must be on or before to" };
  const rawLimit = params.get("limit");
  let limit = 50;
  if (rawLimit !== null && rawLimit !== "") {
    if (!/^[0-9]+$/.test(rawLimit)) return { error: "limit must be an integer from 1 to 200" };
    limit = Number(rawLimit);
    if (limit < 1 || limit > 200) return { error: "limit must be an integer from 1 to 200" };
  }
  return { state: base.state, type: base.type, from, to, limit };
}

export async function queryActiveTfrs(db: D1Database, state?: string, type?: string) {
  const fresh = await getFreshness(db);
  if (!fresh.ok) return { status: 503 as const, body: { error: "service_unavailable", message: fresh.error, fetched_at: fresh.fetched_at, data_age_seconds: fresh.data_age_seconds, official_faa_url: "https://tfr.faa.gov/tfr3/?page=list", disclaimer: TFR_DISCLAIMER } };

  const clauses = ["status = 'active'"];
  const binds: unknown[] = [];
  if (state) { clauses.push("state = ?"); binds.push(state); }
  if (type) { clauses.push("UPPER(type) LIKE ?"); binds.push(`%${type}%`); }

  const rows = await db.prepare(`SELECT * FROM tfrs WHERE ${clauses.join(" AND ")} ORDER BY last_seen_at DESC, notam_id ASC`).bind(...binds).all();
  const tfrs = (rows.results || []).map(rowToRecord);
  return {
    status: 200 as const,
    body: {
      fetched_at: fresh.fetched_at,
      data_age_seconds: fresh.data_age_seconds,
      observed_since: fresh.observed_since,
      history_note: `Observed by us since ${fresh.observed_since}; not a complete historical archive.`,
      official_faa_url: "https://tfr.faa.gov/tfr3/?page=list",
      filters: { state: state ?? null, type: type ?? null },
      count: tfrs.length,
      tfrs,
      disclaimer: TFR_DISCLAIMER,
    },
  };
}

export async function queryTfrById(db: D1Database, rawId: string) {
  const notamId = normalizeNotamId(rawId);
  if (!notamId) return { status: 400 as const, body: { error: "bad_request", message: "Invalid NOTAM id. Use format like 6-5418 or 6_5418." } };
  const fresh = await getFreshness(db);
  if (!fresh.ok) return { status: 503 as const, body: { error: "service_unavailable", message: fresh.error, fetched_at: fresh.fetched_at, data_age_seconds: fresh.data_age_seconds, official_faa_url: faaDetailUrl(notamId), disclaimer: TFR_DISCLAIMER } };

  const row = await db.prepare("SELECT * FROM tfrs WHERE notam_id = ?").bind(notamId).first();
  if (!row) {
    return { status: 404 as const, body: { error: "not_found", message: `TFR ${notamId} not found in our observed snapshots.`, official_faa_url: faaDetailUrl(notamId), disclaimer: TFR_DISCLAIMER } };
  }
  const versions = await db.prepare("SELECT observed_at, mod_date, content_hash, snapshot_json FROM tfr_versions WHERE notam_id = ? ORDER BY id ASC").bind(notamId).all<{ observed_at: string; mod_date: string | null; content_hash: string; snapshot_json: string }>();
  return {
    status: 200 as const,
    body: {
      fetched_at: fresh.fetched_at,
      data_age_seconds: fresh.data_age_seconds,
      observed_since: fresh.observed_since,
      history_note: `Observed by us since ${fresh.observed_since}; not a complete historical archive.`,
      official_faa_url: faaDetailUrl(notamId),
      tfr: rowToRecord(row),
      versions_observed: (versions.results || []).map((v) => ({
        observed_at: v.observed_at,
        mod_date: v.mod_date,
        snapshot: JSON.parse(v.snapshot_json),
      })),
      disclaimer: TFR_DISCLAIMER,
    },
  };
}

export async function queryTfrHistory(db: D1Database, q: { state?: string; type?: string; from?: string; to?: string; limit: number }) {
  const fresh = await getFreshness(db);
  if (!fresh.ok) return { status: 503 as const, body: { error: "service_unavailable", message: fresh.error, fetched_at: fresh.fetched_at, data_age_seconds: fresh.data_age_seconds, official_faa_url: "https://tfr.faa.gov/tfr3/?page=list", disclaimer: TFR_DISCLAIMER } };

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (q.state) { clauses.push("state = ?"); binds.push(q.state); }
  if (q.type) { clauses.push("UPPER(type) LIKE ?"); binds.push(`%${q.type}%`); }
  if (q.from) { clauses.push("last_seen_at >= ?"); binds.push(`${q.from}T00:00:00Z`); }
  if (q.to) { clauses.push("first_seen_at <= ?"); binds.push(`${q.to}T23:59:59Z`); }

  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = await db.prepare(`SELECT * FROM tfrs ${where} ORDER BY first_seen_at DESC, notam_id ASC LIMIT ?`).bind(...binds, q.limit).all();
  const tfrs = (rows.results || []).map(rowToRecord);
  return {
    status: 200 as const,
    body: {
      fetched_at: fresh.fetched_at,
      data_age_seconds: fresh.data_age_seconds,
      observed_since: fresh.observed_since,
      history_note: `Observed by us since ${fresh.observed_since}; not a complete historical archive.`,
      official_faa_url: "https://tfr.faa.gov/tfr3/?page=list",
      filters: { state: q.state ?? null, type: q.type ?? null, from: q.from ?? null, to: q.to ?? null, limit: q.limit },
      count: tfrs.length,
      tfrs,
      disclaimer: TFR_DISCLAIMER,
    },
  };
}

export async function queryTfrSample(db?: D1Database) {
  if (db) {
    try {
      const fresh = await getFreshness(db);
      const row = await db.prepare("SELECT * FROM tfrs WHERE status = 'active' AND state IN ('NV', 'CO', 'CA', 'TX', 'WA', 'OR', 'AZ', 'UT') ORDER BY CASE WHEN state = 'NV' THEN 0 ELSE 1 END, last_seen_at DESC, notam_id ASC LIMIT 1").first();
      const countRow = await db.prepare("SELECT COUNT(*) as c FROM tfrs WHERE status = 'active'").first<{ c: number }>();
      if (fresh.ok && row) {
        return {
          sample: true,
          fetched_at: fresh.fetched_at,
          data_age_seconds: fresh.data_age_seconds,
          observed_since: fresh.observed_since,
          history_note: `Observed by us since ${fresh.observed_since}; not a complete historical archive.`,
          official_faa_url: "https://tfr.faa.gov/tfr3/?page=list",
          active_count: countRow?.c ?? 1,
          sample_tfr: rowToRecord(row),
          paid_endpoints: {
            active: "/v1/tfr/active?state=NV&type=SECURITY ($0.003)",
            by_id: "/v1/tfr/6-5418 ($0.003)",
            history: "/v1/tfr/history?state=NV&from=2026-12-30 ($0.005)",
          },
          disclaimer: TFR_DISCLAIMER,
        };
      }
    } catch {}
  }
  return {
    sample: true,
    fetched_at: "2026-12-30T09:00:00Z",
    data_age_seconds: 0,
    observed_since: "2026-12-30T09:00:00Z",
    history_note: "Observed by us since 2026-12-30; not a complete historical archive.",
    official_faa_url: "https://tfr.faa.gov/tfr3/?page=list",
    sample_tfr: {
      notam_id: "6/5418",
      state: "NV",
      facility: "ZLA",
      type: "SECURITY",
      description: "Las Vegas, NV, Thursday, December 31, 2026 through Friday, January 1, 2027 Local",
      location: "Las Vegas, Nevada near LAS VEGAS VORTAC (LAS)",
      starts_utc: "2027-01-01T05:00:00Z",
      ends_utc: "2027-01-01T10:00:00Z",
      areas: [{ center: { lat: 36.1233, lon: -115.1706 }, radius_nm: 1.5, altitude: "From the surface up to and including 1000 feet AGL" }],
      official_faa_url: "https://tfr.faa.gov/tfr3/?page=detail_6_5418",
      status: "active",
    },
    paid_endpoints: {
      active: "/v1/tfr/active?state=NV&type=SECURITY ($0.003)",
      by_id: "/v1/tfr/6-5418 ($0.003)",
      history: "/v1/tfr/history?state=NV&from=2026-12-30 ($0.005)",
    },
    disclaimer: TFR_DISCLAIMER,
  };
}

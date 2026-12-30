import fs from "node:fs";

const UA = "FieldDataAPI/1.0 (ari.thread1@gmail.com)";
const MONTHS = {
  january: "01", february: "02", march: "03", april: "04", may: "05", june: "06",
  july: "07", august: "08", september: "09", october: "10", november: "11", december: "12",
};
const esc = (v) => v === null || v === undefined ? "NULL" : "'" + String(v).replace(/'/g, "''") + "'";
function parseDate(text) {
  if (!text) return null;
  const m = /([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\s+at\s+(\d{2})(\d{2})\s*UTC/i.exec(text);
  if (!m) return null;
  const mon = MONTHS[m[1].toLowerCase()];
  return mon ? `${m[3]}-${mon}-${m[2].padStart(2, "0")}T${m[4]}:${m[5]}:00Z` : null;
}
function dms(d, m, s, h) {
  const v = Number(d) + Number(m) / 60 + Number(s) / 3600;
  return Math.round((h === "S" || h === "W" ? -1 : 1) * v * 10000) / 10000;
}
function parseWebText(html) {
  const plain = html.replace(/&#xBA;|&#186;|&deg;|&ordm;/gi, "°").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const loc = /Location\s*:\s*(.+?)\s+(?:Beginning Date and Time|Issue Date|Ending Date and Time|Reason for NOTAM)\s*:/i.exec(plain)?.[1]?.trim().slice(0, 200) ?? null;
  const start = parseDate(/Beginning Date and Time\s*:\s*(.+?)\s+(?:Ending Date and Time|Reason for NOTAM|Type)\s*:/i.exec(plain)?.[1] ?? null);
  const end = parseDate(/Ending Date and Time\s*:\s*(.+?)\s+(?:Reason for NOTAM|Type|Replaced NOTAM)\s*:/i.exec(plain)?.[1] ?? null);
  const areas = [];
  for (const block of plain.split(/Airspace Definition\s*:/i).slice(1)) {
    const snip = block.slice(0, 700);
    const a = {};
    const cm = /Latitude\s*:\s*(\d{1,3})[°º](\d{1,2})'(\d{1,2}(?:\.\d+)?)"([NS]),\s*Longitude\s*:\s*(\d{1,3})[°º](\d{1,2})'(\d{1,2}(?:\.\d+)?)"([EW])/i.exec(snip);
    if (cm) a.center = { lat: dms(cm[1], cm[2], cm[3], cm[4].toUpperCase()), lon: dms(cm[5], cm[6], cm[7], cm[8].toUpperCase()) };
    const rm = /Radius\s*:\s*(\d+(?:\.\d+)?)\s*nautical miles/i.exec(snip);
    if (rm) a.radius_nm = Number(rm[1]);
    const am = /Altitude\s*:\s*(.+?)(?:\s+Effective Date|\s+ENDSECTION|\s+Area\s+[A-Z]|$)/i.exec(snip);
    if (am) a.altitude = am[1].trim().slice(0, 140);
    if (a.center || a.radius_nm !== undefined || a.altitude) areas.push(a);
  }
  return { location: loc, starts_utc: start, ends_utc: end, areas, plain_text: plain.slice(0, 4000) };
}
function simpleHash(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) { const ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

const now = new Date().toISOString();
const list = await fetch("https://tfr.faa.gov/tfrapi/getTfrList", { headers: { "User-Agent": UA } }).then((r) => r.json());
const stmts = [];
let detailCount = 0;
for (const item of list) {
  const id = String(item.notam_id || "").trim();
  if (!id) continue;
  const state = String(item.state || "").trim().toUpperCase();
  const facility = String(item.facility || "").trim().toUpperCase();
  const type = String(item.type || "").trim().toUpperCase();
  const description = String(item.description || "").trim();
  const modDate = item.mod_date ? String(item.mod_date).trim() : null;
  const modAbs = item.mod_abs_time ? String(item.mod_abs_time).trim() : null;
  const faaUrl = "https://tfr.faa.gov/tfr3/?page=detail_" + id.replace(/\//g, "_");
  const hash = simpleHash(JSON.stringify([id, state, facility, type, description, modDate, modAbs]));

  let parsed = { location: null, starts_utc: null, ends_utc: null, areas: [], plain_text: null };
  try {
    const wt = await fetch("https://tfr.faa.gov/tfrapi/getWebText?notamId=" + encodeURIComponent(id), { headers: { "User-Agent": UA } }).then((r) => r.json());
    if (Array.isArray(wt) && wt[0]?.text) {
      parsed = parseWebText(wt[0].text);
      detailCount++;
    }
  } catch {}
  await new Promise((r) => setTimeout(r, 40));

  stmts.push(`INSERT OR REPLACE INTO tfrs (notam_id, state, facility, type, description, mod_date, mod_abs_time, starts_utc, ends_utc, location, areas_json, raw_text, faa_url, first_seen_at, last_seen_at, expired_at, status, content_hash) VALUES (${[id, state, facility, type, description, modDate, modAbs, parsed.starts_utc, parsed.ends_utc, parsed.location, JSON.stringify(parsed.areas), parsed.plain_text, faaUrl, now, now, null, "active", hash].map(esc).join(", ")});`);
  const snap = JSON.stringify({ notam_id: id, state, facility, type, description, mod_date: modDate, starts_utc: parsed.starts_utc, ends_utc: parsed.ends_utc, location: parsed.location, areas: parsed.areas });
  stmts.push(`INSERT INTO tfr_versions (notam_id, observed_at, mod_date, content_hash, snapshot_json) VALUES (${[id, now, modDate, hash, snap].map(esc).join(", ")});`);
}
stmts.push(`INSERT INTO tfr_refresh_log (fetched_at, ok, active_count, new_count, changed_count, expired_count) VALUES (${esc(now)}, 1, ${list.length}, ${list.length}, 0, 0);`);
fs.writeFileSync("/tmp/seed_tfr.sql", stmts.join("\n"));
console.log("Generated /tmp/seed_tfr.sql for", list.length, "TFRs (", detailCount, "with parsed webtext)");

import fs from "node:fs";

// 1. NOAA tide prediction stations
const stRes = await fetch("https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=tidepredictions");
if (!stRes.ok) throw new Error("NOAA stations fetch failed: " + stRes.status);
const stJson = await stRes.json();
const stations = stJson.stations
  .filter((s) => s.id && typeof s.lat === "number" && typeof s.lng === "number")
  .map((s) => [
    String(s.id),
    String(s.name || ""),
    String(s.state || ""),
    Math.round(s.lat * 10000) / 10000,
    Math.round(s.lng * 10000) / 10000,
  ]);
fs.writeFileSync(
  "src/data/noaa-tide-stations.json",
  JSON.stringify({ retrieved: "2026-12-30", count: stations.length, fields: ["id", "name", "state", "lat", "lon"], stations })
);
console.log("NOAA stations saved:", stations.length, "bytes:", fs.statSync("src/data/noaa-tide-stations.json").size);

// 2. OPM federal holidays ICS
const opmRes = await fetch("https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/holidays.ics", {
  headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36" },
});
if (!opmRes.ok) throw new Error("OPM fetch failed: " + opmRes.status);
const ics = await opmRes.text();
const events = [];
for (const b of ics.split("BEGIN:VEVENT").slice(1)) {
  const unfolded = b.replace(/\r?\n[ \t]/g, "");
  const dtMatch = /DTSTART(?:;[^:]*)?:(\d{4})(\d{2})(\d{2})/.exec(unfolded);
  const sumMatch = /SUMMARY:([^\r\n]+)/.exec(unfolded);
  if (dtMatch && sumMatch) {
    events.push({ date: dtMatch[1] + "-" + dtMatch[2] + "-" + dtMatch[3], name: sumMatch[1].trim() });
  }
}
events.sort((a, b) => a.date.localeCompare(b.date));
const seen = new Set();
const unique = events.filter((e) => {
  const k = e.date + "|" + e.name;
  if (seen.has(k)) return false;
  seen.add(k);
  return true;
});
const years = [...new Set(unique.map((e) => Number(e.date.slice(0, 4))))].sort((a, b) => a - b);
fs.writeFileSync(
  "src/data/opm-holidays.json",
  JSON.stringify(
    {
      source: "https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/holidays.ics",
      retrieved: "2026-12-30",
      min_year: years[0],
      max_year: years[years.length - 1],
      count: unique.length,
      holidays: unique,
    },
    null,
    2
  )
);
console.log("OPM holidays saved:", unique.length, "years:", years[0], "..", years[years.length - 1]);

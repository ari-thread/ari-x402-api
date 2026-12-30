import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const { default: app } = await import(pathToFileURL(process.env.X402_TEST_BUNDLE).href);

// Minimal in-memory D1 mock supporting our TFR SQL queries
class MockD1 {
  constructor() {
    this.tfrs = new Map();
    this.versions = [];
    this.logs = [];
  }
  prepare(sql) {
    const db = this;
    return {
      _binds: [],
      bind(...args) { this._binds = args; return this; },
      async run() {
        const b = this._binds;
        if (sql.startsWith("INSERT INTO tfr_refresh_log")) {
          if (sql.includes("ok, error")) {
            db.logs.push({ id: db.logs.length + 1, fetched_at: b[0], ok: 0, active_count: null, error: b[1] });
          } else if (sql.includes("ok, active_count, error")) {
            db.logs.push({ id: db.logs.length + 1, fetched_at: b[0], ok: 0, active_count: b[1], error: b[2] });
          } else {
            db.logs.push({ id: db.logs.length + 1, fetched_at: b[0], ok: 1, active_count: b[1], new_count: b[2], changed_count: b[3], expired_count: b[4], error: null });
          }
        } else if (sql.startsWith("INSERT INTO tfrs")) {
          db.tfrs.set(b[0], {
            notam_id: b[0], state: b[1], facility: b[2], type: b[3], description: b[4],
            mod_date: b[5], mod_abs_time: b[6], starts_utc: b[7], ends_utc: b[8],
            location: b[9], areas_json: b[10], raw_text: b[11], faa_url: b[12],
            first_seen_at: b[13], last_seen_at: b[14], expired_at: null, status: "active", content_hash: b[15],
          });
        } else if (sql.startsWith("UPDATE tfrs SET status='expired'")) {
          const row = db.tfrs.get(b[1]);
          if (row) { row.status = "expired"; row.expired_at = b[0]; }
        } else if (sql.startsWith("UPDATE tfrs SET last_seen_at=")) {
          const row = db.tfrs.get(b[1]);
          if (row) row.last_seen_at = b[0];
        } else if (sql.startsWith("INSERT INTO tfr_versions")) {
          db.versions.push({ id: db.versions.length + 1, notam_id: b[0], observed_at: b[1], mod_date: b[2], content_hash: b[3], snapshot_json: b[4] });
        }
        return { success: true };
      },
      async first() {
        const b = this._binds;
        if (sql.includes("FROM tfr_refresh_log WHERE ok = 1 ORDER BY id DESC")) {
          const ok = db.logs.filter((l) => l.ok === 1);
          return ok.length ? ok[ok.length - 1] : null;
        }
        if (sql.includes("FROM tfr_refresh_log WHERE ok = 1 ORDER BY id ASC")) {
          const ok = db.logs.filter((l) => l.ok === 1);
          return ok.length ? ok[0] : null;
        }
        if (sql.includes("SELECT COUNT(*) as c FROM tfrs WHERE status = 'active'")) {
          return { c: [...db.tfrs.values()].filter((r) => r.status === "active").length };
        }
        if (sql.includes("FROM tfrs WHERE status = 'active' ORDER BY last_seen_at DESC LIMIT 1")) {
          return [...db.tfrs.values()].find((r) => r.status === "active") || null;
        }
        if (sql.includes("FROM tfrs WHERE notam_id = ?")) {
          return db.tfrs.get(b[0]) || null;
        }
        return null;
      },
      async all() {
        const b = this._binds;
        if (sql.includes("FROM tfr_versions WHERE notam_id = ?")) {
          return { results: db.versions.filter((v) => v.notam_id === b[0]) };
        }
        if (sql.includes("FROM tfrs")) {
          let rows = [...db.tfrs.values()];
          let idx = 0;
          if (sql.includes("status = 'active'")) rows = rows.filter((r) => r.status === "active");
          if (sql.includes("state = ?")) { const st = b[idx++]; rows = rows.filter((r) => r.state === st); }
          if (sql.includes("UPPER(type) LIKE ?")) { const pat = String(b[idx++]).replace(/%/g, ""); rows = rows.filter((r) => r.type.toUpperCase().includes(pat)); }
          if (sql.includes("last_seen_at >= ?")) { const f = b[idx++]; rows = rows.filter((r) => r.last_seen_at >= f); }
          if (sql.includes("first_seen_at <= ?")) { const t = b[idx++]; rows = rows.filter((r) => r.first_seen_at <= t); }
          if (sql.includes("LIMIT ?")) { const lim = b[idx++]; rows = rows.slice(0, lim); }
          return { results: rows };
        }
        return { results: [] };
      },
    };
  }
}

const calls = [];
let failSupported = true; // Test resilience even when /supported fails on cold start!
let failUpstreams = false;

globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  const body = init?.body ? JSON.parse(init.body) : null;
  calls.push({ url, body });

  if (url.endsWith("/supported")) {
    if (failSupported) return new Response("upstream error", { status: 502 });
    return new Response(JSON.stringify({ kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:8453" }], extensions: ["bazaar"], signers: {} }), { headers: { "content-type": "application/json" } });
  }
  if (url.endsWith("/verify")) {
    return new Response(JSON.stringify({ isValid: true, payer: "0x1111111111111111111111111111111111111111" }), { headers: { "content-type": "application/json" } });
  }
  if (url.endsWith("/settle")) {
    assert.equal(body.paymentPayload.payload.authorization.value, body.paymentRequirements.amount);
    return new Response(JSON.stringify({ success: true, transaction: "0xmock", network: "eip155:8453", payer: "0x1111111111111111111111111111111111111111" }), { headers: { "content-type": "application/json" } });
  }
  if (failUpstreams) return new Response("down", { status: 503 });

  if (url.includes("tfr.faa.gov/tfrapi/getTfrList")) {
    return new Response(JSON.stringify([
      { notam_id: "6/5418", facility: "ZLA", state: "NV", type: "SECURITY", description: "Las Vegas, NV", mod_date: "12/29/2026 20:25:00", mod_abs_time: "202612292025" },
      { notam_id: "6/5448", facility: "ZID", state: "OH", type: "VIP", description: "Cincinnati, OH", mod_date: "12/29/2026 23:55:00", mod_abs_time: "202612292355" },
    ]), { headers: { "content-type": "application/json" } });
  }
  if (url.includes("tfr.faa.gov/tfrapi/getWebText")) {
    return new Response(JSON.stringify([{
      notam_id: "6/5418",
      text: "Location : Las Vegas, Nevada near LAS VEGAS VORTAC (LAS) Beginning Date and Time : January 01, 2027 at 0500 UTC Ending Date and Time : January 01, 2027 at 1000 UTC Reason for NOTAM : Security Airspace Definition: Center: (Latitude: 36&#xBA;07'24\"N, Longitude: 115&#xBA;10'14\"W) Radius: 1.5 nautical miles Altitude: From the surface up to and including 1000 feet AGL Effective Date(s): ...",
    }]), { headers: { "content-type": "application/json" } });
  }
  if (url.includes("api.tidesandcurrents.noaa.gov")) {
    return new Response(JSON.stringify({
      predictions: [
        { t: "2026-12-30 01:11", v: "4.605", type: "H" },
        { t: "2026-12-30 07:22", v: "0.318", type: "L" },
      ],
    }), { headers: { "content-type": "application/json" } });
  }
  if (url.includes("aviationweather.gov/api/data/metar")) {
    return new Response(JSON.stringify([{
      icaoId: "KPHL", name: "Philadelphia Intl", reportTime: "2026-12-30T09:00:00Z", temp: 1.7, dewp: 0.6, wdir: 340, wspd: 9, visib: 6, altim: 1009.6, fltCat: "MVFR", rawOb: "METAR KPHL ...", clouds: [],
    }]), { headers: { "content-type": "application/json" } });
  }
  if (url.includes("aviationweather.gov/api/data/taf")) {
    return new Response(JSON.stringify([{
      icaoId: "KPHL", issueTime: "2026-12-30T08:35:00Z", validTimeFrom: 1798621200, validTimeTo: 1798718400, rawTAF: "TAF KPHL ...", fcsts: [],
    }]), { headers: { "content-type": "application/json" } });
  }
  throw new Error("unexpected fetch " + url);
};

const db = new MockD1();
const env = { PAY_TO: "0xd6B8E80A812C656E80324cE1dEB748BbC6f19704", FACILITATOR_URL: "https://facilitator.test", NETWORK: "eip155:8453", TFR_DB: db };
const req = (p, headers = {}, method = "GET") => app.fetch(new Request("https://api.608fieldprep.com" + p, { method, headers }), env);
const dec = (h) => JSON.parse(Buffer.from(h, "base64").toString());
const pay = (pr) => ({
  "PAYMENT-SIGNATURE": Buffer.from(JSON.stringify({
    x402Version: 2, resource: pr.resource, accepted: pr.accepts[0], extensions: pr.extensions,
    payload: { signature: "0x00", authorization: { from: "0x1111111111111111111111111111111111111111", to: env.PAY_TO, value: pr.accepts[0].amount, validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 300), nonce: "0x" + "22".repeat(32) } },
  })).toString("base64"),
});
const settlements = () => calls.filter((c) => c.url.endsWith("/settle"));

// 1. Cold start resilience: even with /supported failing (502), 20 concurrent unpaid requests return 402 (zero 500s!)
const burst = await Promise.all(Array.from({ length: 20 }, () => req("/v1/tides?station=8518750")));
assert.ok(burst.every((r) => r.status === 402), "Cold-start concurrent unpaid probes must all return 402, never 500");
failSupported = false;

// Helper for paid request
async function paidGet(path, expectedAmount) {
  const c = await req(path);
  assert.equal(c.status, 402, "unpaid " + path);
  const pr = dec(c.headers.get("payment-required"));
  if (expectedAmount) assert.equal(pr.accepts[0].amount, expectedAmount, "price " + path);
  const before = settlements().length;
  const r = await req(path, pay(pr));
  return { r, before, pr };
}

// 2. FAA TFR: before cron refresh -> paid request returns 503 with ZERO settlements!
{
  const { r, before } = await paidGet("/v1/tfr/active", "3000");
  assert.equal(r.status, 503);
  assert.equal(settlements().length, before, "503 TFR must NOT settle");
}

// Run scheduled cron to populate D1
let waited = null;
await app.scheduled({}, env, { waitUntil: (p) => { waited = p; } });
await waited;
assert.equal(db.tfrs.size, 2);

// Now active TFR works and settles
{
  const { r, before } = await paidGet("/v1/tfr/active?state=NV", "3000");
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.count, 1);
  assert.equal(body.tfrs[0].notam_id, "6/5418");
  assert.equal(body.tfrs[0].areas[0].center.lat, 36.1233);
  assert.equal(body.tfrs[0].areas[0].center.lon, -115.1706);
  assert.equal(body.tfrs[0].areas[0].radius_nm, 1.5);
  assert.ok(body.disclaimer.includes("Not for flight planning"));
  assert.ok(body.history_note.includes("Observed by us since"));
  assert.equal(settlements().length, before + 1);
}

// TFR by ID + 404 uncharged
{
  const { r, before } = await paidGet("/v1/tfr/6-5418", "3000");
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.tfr.notam_id, "6/5418");
  assert.equal(body.versions_observed.length, 1);
  assert.equal(settlements().length, before + 1);

  const nf = await paidGet("/v1/tfr/9-9999", "3000");
  assert.equal(nf.r.status, 404);
  assert.equal(settlements().length, nf.before, "404 TFR must NOT settle");
}

// TFR history
{
  const { r, before } = await paidGet("/v1/tfr/history?limit=10", "5000");
  assert.equal(r.status, 200);
  assert.equal((await r.json()).count, 2);
  assert.equal(settlements().length, before + 1);
}

// 3. NOAA Tides: station ID, lat/lon nearest, upstream 503 uncharged
{
  const { r, before } = await paidGet("/v1/tides?station=8518750&date=2026-12-30&days=1", "2000");
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.station.id, "8518750");
  assert.equal(body.predictions.length, 2);
  assert.ok(body.disclaimer.includes("Not for navigation"));
  assert.equal(settlements().length, before + 1);

  const near = await paidGet("/v1/tides?lat=40.70&lon=-74.01&date=2026-12-30", "2000");
  assert.equal(near.r.status, 200);
  const nb = await near.r.json();
  assert.equal(nb.station.id, "8518750");
  assert.ok(typeof nb.station.distance_km === "number");

  failUpstreams = true;
  const down = await paidGet("/v1/tides?station=8518750&date=2026-12-30", "2000");
  assert.equal(down.r.status, 503);
  assert.equal(settlements().length, down.before, "503 NOAA must NOT settle");
  failUpstreams = false;
}

// 4. US OPM Federal Holidays & Business Days
{
  const { r, before } = await paidGet("/v1/us/business-days?op=count&from=2026-12-24&to=2027-01-04", "2000");
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.business_days, 6);
  assert.equal(body.years_covered, "2021-2030");
  assert.equal(body.holidays_in_range.length, 2);
  assert.equal(settlements().length, before + 1);

  // Check weekend-observed holiday: 2026-07-03 (Friday observed for Sat Jul 4, 2026)
  const chk = await paidGet("/v1/us/business-days?op=check&date=2026-07-03", "2000");
  assert.equal(chk.r.status, 200);
  const cb = await chk.r.json();
  assert.equal(cb.is_federal_holiday, true);
  assert.equal(cb.is_business_day, false);

  // Add business days across Christmas
  const add = await paidGet("/v1/us/business-days?op=add&date=2026-12-24&n=2", "2000");
  assert.equal(add.r.status, 200);
  assert.equal((await add.r.json()).result_date, "2026-12-29");
}

// 5. Aviation METAR & TAF
{
  const { r, before } = await paidGet("/v1/aviation/metar?ids=KPHL&taf=true", "2000");
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.metars[0].icao, "KPHL");
  assert.equal(body.tafs[0].icao, "KPHL");
  assert.ok(body.disclaimer.includes("Not for flight planning"));
  assert.equal(settlements().length, before + 1);

  // Bad ICAO on unpaid -> 402, on paid -> 400 uncharged
  const badUnpaid = await req("/v1/aviation/metar?ids=INVALID");
  assert.equal(badUnpaid.status, 402);
  const badPaid = await req("/v1/aviation/metar?ids=INVALID", pay(dec(badUnpaid.headers.get("payment-required"))));
  assert.equal(badPaid.status, 400);
  assert.equal(settlements().length, before + 1);
}

// 6. Civics 128 (no multiple choice; rules never decide eligibility)
{
  const { r, before } = await paidGet("/v1/civics128/questions?section=government&n=2", "100000");
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.format, "spoken_open_ended");
  assert.equal(body.questions.length, 2);
  assert.equal(body.questions[0].choices, undefined);
  assert.equal(body.questions[0].answerIndex, undefined);
  assert.ok(Array.isArray(body.questions[0].acceptedAnswers));
  assert.equal(settlements().length, before + 1);

  const ac = await paidGet("/v1/civics128/answer-check?number=1&answer=republic", "5000");
  assert.equal(ac.r.status, 200);
  const acb = await ac.r.json();
  assert.equal(acb.listedMatch, true);
  assert.ok(acb.note.includes("officer decides"));

  const rules = await paidGet("/v1/civics128/rules?topic=filing-date&filing_date=2026-01-15", "5000");
  assert.equal(rules.r.status, 200);
  const rb = await rules.r.json();
  assert.ok(rb.disclaimer.includes("not legal advice"));
  assert.equal(rb.matchingRuleRange.test, "2025 Naturalization Civics Test");

  // Invalid filing_date -> 400 with ruleText, uncharged!
  const beforeBad = settlements().length;
  const badRulesUnpaid = await req("/v1/civics128/rules?topic=filing-date&filing_date=not-a-date");
  assert.equal(badRulesUnpaid.status, 402);
  const badRulesPaid = await req("/v1/civics128/rules?topic=filing-date&filing_date=not-a-date", pay(dec(badRulesUnpaid.headers.get("payment-required"))));
  assert.equal(badRulesPaid.status, 400);
  const brb = await badRulesPaid.json();
  assert.ok(brb.ruleText);
  assert.equal(settlements().length, beforeBad);
}

// 7. Radio Tech
{
  const { r } = await paidGet("/v1/radiotech/questions?subelement=T1&n=2", "100000");
  assert.equal(r.status, 200);
  assert.equal((await r.json()).questions.length, 2);

  const bp = await paidGet("/v1/radiotech/band-privileges?freq_mhz=146.52", "5000");
  assert.equal(bp.r.status, 200);
  assert.equal((await bp.r.json()).technician_authorized, true);

  const calc = await paidGet("/v1/radiotech/rf-calc?op=dipole&freq_mhz=146", "5000");
  assert.equal(calc.r.status, 200);
  assert.ok((await calc.r.json()).practical_estimate_ft > 3.1);
}

// 8. Nav Rules (every response carries "Exam study only, never for navigation.")
{
  const s = await (await req("/v1/navrules/sample")).json();
  assert.equal(s.note, "Exam study only, never for navigation.");

  const { r } = await paidGet("/v1/navrules/questions?section=inland&n=2", "100000");
  assert.equal(r.status, 200);
  const qb = await r.json();
  assert.equal(qb.questions.length, 2);
  assert.equal(qb.note, "Exam study only, never for navigation.");

  const ref = await paidGet("/v1/navrules/reference?topic=steering", "5000");
  assert.equal(ref.r.status, 200);
  const refb = await ref.r.json();
  assert.equal(refb.note, "Exam study only, never for navigation.");
}

// 9. GROL
{
  const { r } = await paidGet("/v1/grol/questions?element=1&n=2", "100000");
  assert.equal(r.status, 200);
  assert.equal((await r.json()).questions.length, 2);

  const q1 = await paidGet("/v1/grol/question?id=1-1A1", "5000");
  assert.equal(q1.r.status, 200);
  assert.equal((await q1.r.json()).question.id, "1-1A1");

  const st = await paidGet("/v1/grol/structure", "5000");
  assert.equal(st.r.status, 200);
  assert.equal((await st.r.json()).pools["3"].questions, 600);

  const fm = await paidGet("/v1/grol/formula?id=swr&z1=50&z2=100", "5000");
  assert.equal(fm.r.status, 200);
  assert.equal((await fm.r.json()).swr, 2);
}

// 10. OpenAPI, Favicon, Free Samples
{
  const fav = await req("/favicon.ico");
  assert.equal(fav.status, 200);
  assert.equal(fav.headers.get("content-type"), "image/x-icon");

  const spec = await (await req("/openapi.json")).json();
  assert.equal(spec.info.title, "Field Data API");
  assert.equal(spec.info.contact.email, "ari.thread1@gmail.com");
  assert.ok(spec.info["x-guidance"].length > 40);
  for (const [p, item] of Object.entries(spec.paths)) {
    const op = item.get;
    if (op["x-payment-info"]) {
      assert.ok(op["x-payment-info"].price.mode === "fixed" || op["x-payment-info"].price.mode === "dynamic", p);
      assert.deepEqual(op["x-payment-info"].protocols, [{ x402: {} }], p);
      assert.ok(op.responses["402"], p);
    } else {
      assert.deepEqual(op.security, [], "free route must declare security: []: " + p);
    }
  }

  for (const samplePath of [
    "/v1/tfr/sample", "/v1/tides/sample", "/v1/us/business-days/sample", "/v1/aviation/metar/sample",
    "/v1/civics128/sample", "/v1/radiotech/sample", "/v1/navrules/sample", "/v1/grol/sample",
  ]) {
    const sr = await req(samplePath);
    assert.equal(sr.status, 200, samplePath);
    assert.equal((await sr.json()).sample, true, samplePath);
  }
}

console.log("All expansion tests passed; mocked settlements:", settlements().length);

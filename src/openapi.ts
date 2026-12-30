import { banks, bankTypes } from "./banks";

export const SERVICE = "Field Data API";
export const CONTACT_EMAIL = "ari.thread1@gmail.com";

const fixedPay = (amount: string) => ({
  price: { mode: "fixed", currency: "USD", amount },
  protocols: [{ x402: {} }],
});

const dynamicQuestionsPay = {
  price: { mode: "dynamic", currency: "USD", min: "0.05", max: "0.50" },
  protocols: [{ x402: {} }],
};

const pay402 = {
  description: "Payment Required (x402). See PAYMENT-REQUIRED header.",
  headers: { "PAYMENT-REQUIRED": { schema: { type: "string" } } },
};

const freeOp = (summary: string, extra: Record<string, unknown> = {}) => ({
  summary,
  security: [],
  responses: { "200": { description: "OK" } },
  ...extra,
});

export function buildOpenApiSpec(baseUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: SERVICE,
      version: "2.0.0",
      description:
        "Pay-per-request public data and technical reference API using x402 (USDC on Base, eip155:8453): FAA TFR snapshots & observed history, NOAA tide predictions, US OPM federal holidays & business days, decoded METAR/TAF aviation weather, refrigerant saturation PT tables, and certification study datasets (EPA 608/609, FAA Part 107, USCIS Civics 128, NCVEC Technician ham radio, USCG Navigation Rules, FCC GROL).",
      contact: { email: CONTACT_EMAIL },
      "x-guidance":
        "All paid endpoints use x402 v2 exact scheme in USDC on Base (eip155:8453). Call any paid endpoint without payment to receive an HTTP 402 PAYMENT-REQUIRED challenge, then retry with PAYMENT-SIGNATURE. Free /sample endpoints exist for every dataset so agents can inspect schemas before paying. Invalid parameters or upstream failures on paid requests return 400/404/503 without settlement. Aviation, tide, navigation, and USCIS rule endpoints are informational/study references only — never use for flight planning, marine navigation, or legal advice.",
    },
    servers: [{ url: baseUrl }],
    paths: {
      "/": { get: freeOp("Service index and endpoint directory") },
      "/health": { get: freeOp("Health check and dataset counts") },
      "/v1/sources": { get: freeOp("Data sources and licenses") },

      // FAA TFRs
      "/v1/tfr/sample": { get: freeOp("Free FAA TFR sample snapshot") },
      "/v1/tfr/active": {
        get: {
          summary: "Active FAA Temporary Flight Restrictions ($0.003, x402)",
          description: "Normalized active FAA TFRs from hourly snapshots with coordinates, radius, altitude, UTC times, and official FAA links. Informational only; not for flight planning.",
          parameters: [
            { name: "state", in: "query", schema: { type: "string", pattern: "^[A-Z]{2}$" }, description: "2-letter US state code (e.g. NV, OH)" },
            { name: "type", in: "query", schema: { type: "string" }, description: "TFR type filter (e.g. SECURITY, VIP, HAZARDS, SPECIAL)" },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402, "503": { description: "Data stale or unavailable (not charged)" } },
          "x-payment-info": fixedPay("0.003"),
        },
      },
      "/v1/tfr/history": {
        get: {
          summary: "Observed FAA TFR history ($0.005, x402)",
          description: "TFRs observed by us since snapshot collection began, including expired TFRs and version history. Not a complete historical archive.",
          parameters: [
            { name: "state", in: "query", schema: { type: "string", pattern: "^[A-Z]{2}$" }, description: "2-letter US state code" },
            { name: "type", in: "query", schema: { type: "string" }, description: "TFR type filter" },
            { name: "from", in: "query", schema: { type: "string", format: "date" }, description: "Start date YYYY-MM-DD" },
            { name: "to", in: "query", schema: { type: "string", format: "date" }, description: "End date YYYY-MM-DD" },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 200, default: 50 }, description: "Max records (1-200)" },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402, "503": { description: "Data stale or unavailable (not charged)" } },
          "x-payment-info": fixedPay("0.005"),
        },
      },
      "/v1/tfr/{notam_id}": {
        get: {
          summary: "Single FAA TFR by NOTAM ID ($0.003, x402)",
          description: "Lookup one TFR and its observed versions by NOTAM ID (use dash or underscore in place of slash, e.g. 6-5418).",
          parameters: [
            { name: "notam_id", in: "path", required: true, schema: { type: "string" }, example: "6-5418", description: "NOTAM ID with dash or underscore (e.g. 6-5418)" },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Invalid NOTAM ID (not charged)" }, "402": pay402, "404": { description: "Not found (not charged)" }, "503": { description: "Data stale or unavailable (not charged)" } },
          "x-payment-info": fixedPay("0.003"),
        },
      },

      // NOAA Tides
      "/v1/tides/sample": { get: freeOp("Free NOAA tide prediction sample") },
      "/v1/tides": {
        get: {
          summary: "NOAA tide predictions ($0.002, x402)",
          description: "High/low astronomical tide predictions in feet (MLLW, local station time) by NOAA station ID or nearest station to lat/lon. Not for navigation.",
          parameters: [
            { name: "station", in: "query", schema: { type: "string" }, example: "8518750", description: "NOAA CO-OPS station ID (provide station OR lat+lon)" },
            { name: "lat", in: "query", schema: { type: "number", minimum: -90, maximum: 90 }, description: "Latitude for nearest station lookup" },
            { name: "lon", in: "query", schema: { type: "number", minimum: -180, maximum: 180 }, description: "Longitude for nearest station lookup" },
            { name: "date", in: "query", schema: { type: "string", format: "date" }, description: "Start date YYYY-MM-DD (default today UTC)" },
            { name: "days", in: "query", schema: { type: "integer", minimum: 1, maximum: 7, default: 1 }, description: "Number of days (1-7)" },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402, "503": { description: "Upstream unavailable (not charged)" } },
          "x-payment-info": fixedPay("0.002"),
        },
      },

      // US OPM Business Days & Holidays
      "/v1/us/business-days/sample": { get: freeOp("Free US OPM federal holidays & business days sample") },
      "/v1/us/business-days": {
        get: {
          summary: "US federal holidays and business days ($0.002, x402)",
          description: "Count business days, add/subtract business days, check a date, or list OPM federal holidays (including weekend-observed dates) for 2021-2030.",
          parameters: [
            { name: "op", in: "query", schema: { type: "string", enum: ["count", "add", "check", "holidays"] }, description: "Operation (inferred from params if omitted)" },
            { name: "from", in: "query", schema: { type: "string", format: "date" }, description: "Start date YYYY-MM-DD (for op=count)" },
            { name: "to", in: "query", schema: { type: "string", format: "date" }, description: "End date YYYY-MM-DD (for op=count)" },
            { name: "date", in: "query", schema: { type: "string", format: "date" }, description: "Date YYYY-MM-DD (for op=add or op=check)" },
            { name: "n", in: "query", schema: { type: "integer", minimum: -365, maximum: 365 }, description: "Business days to add/subtract (for op=add)" },
            { name: "year", in: "query", schema: { type: "integer", minimum: 2021, maximum: 2030 }, description: "Year (for op=holidays)" },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": fixedPay("0.002"),
        },
      },

      // Aviation METAR/TAF
      "/v1/aviation/metar/sample": { get: freeOp("Free decoded METAR sample") },
      "/v1/aviation/metar": {
        get: {
          summary: "Decoded aviation METAR and optional TAF ($0.002, x402)",
          description: "Decoded METAR observations (and optional TAF forecasts) for 1 to 10 ICAO airport IDs from AviationWeather.gov, cached 10 minutes. Not for flight planning.",
          parameters: [
            { name: "ids", in: "query", required: true, schema: { type: "string" }, example: "KDEN,KJFK", description: "1-10 comma-separated 4-char ICAO station IDs" },
            { name: "taf", in: "query", schema: { type: "boolean", default: false }, description: "Include decoded TAF forecasts" },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402, "503": { description: "Upstream unavailable (not charged)" } },
          "x-payment-info": fixedPay("0.002"),
        },
      },

      // Refrigerants
      "/v1/refrigerants": { get: freeOp("List refrigerants with safety class, GWP, and valid ranges") },
      "/v1/refrigerants/{id}": {
        get: freeOp("Refrigerant metadata", {
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" }, example: "R-410A" }],
          responses: { "200": { description: "OK" }, "404": { description: "Unknown refrigerant" } },
        }),
      },
      "/v1/refrigerants/{id}/sample": {
        get: freeOp("Free refrigerant PT sample at 40 °F", {
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" }, example: "R-410A" }],
        }),
      },
      "/v1/refrigerants/{id}/pt": {
        get: {
          summary: "Refrigerant PT lookup ($0.005, x402)",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" }, example: "R-410A" },
            { name: "temp_f", in: "query", schema: { type: "number" }, description: "Temperature in °F (provide temp_f or psig)" },
            { name: "psig", in: "query", schema: { type: "number" }, description: "Gauge pressure in psig (provide temp_f or psig)" },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad or out-of-range parameter (not charged)" }, "402": pay402, "404": { description: "Unknown refrigerant (not charged)" } },
          "x-payment-info": fixedPay("0.005"),
        },
      },

      // EPA 608
      "/v1/epa608/sample": { get: freeOp("2 free EPA 608 sample questions") },
      "/v1/epa608/questions": {
        get: {
          summary: "EPA 608 practice questions ($0.05/question, x402)",
          parameters: [
            { name: "type", in: "query", schema: { type: "string", enum: ["core", "1", "2", "3", "all"], default: "all" } },
            { name: "n", in: "query", schema: { type: "integer", minimum: 1, maximum: 10, default: 5 } },
            { name: "seed", in: "query", schema: { type: "string" } },
            { name: "supplemental", in: "query", schema: { type: "boolean", default: true } },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": dynamicQuestionsPay,
        },
      },

      // Generic existing banks (epa609, part107)
      ...Object.fromEntries(banks.flatMap((bank) => [
        ["/v1/" + bank.slug + "/sample", { get: freeOp("2 free " + bank.name + " sample questions") }],
        ["/v1/" + bank.slug + "/questions", {
          get: {
            summary: `${bank.name} practice questions ($0.05/question, x402)`,
            parameters: [
              { name: "type", in: "query", schema: { type: "string", enum: bankTypes(bank), default: "all" } },
              { name: "n", in: "query", schema: { type: "integer", minimum: 1, maximum: 10, default: 5 } },
              { name: "seed", in: "query", schema: { type: "string" } },
            ],
            responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
            "x-payment-info": dynamicQuestionsPay,
          },
        }],
      ])),

      // Civics 128 (spoken open-ended, no multiple-choice)
      "/v1/civics128/sample": { get: freeOp("2 free official USCIS 2025 Civics questions") },
      "/v1/civics128/questions": {
        get: {
          summary: "USCIS 2025 Civics questions ($0.05/question, x402)",
          description: "Official spoken open-ended USCIS 2025 Naturalization Civics questions with all accepted answers (no multiple choice).",
          parameters: [
            { name: "section", in: "query", schema: { type: "string", enum: ["government", "history", "symbols", "all"], default: "all" } },
            { name: "star", in: "query", schema: { type: "boolean" }, description: "Filter to 65/20 asterisk questions" },
            { name: "n", in: "query", schema: { type: "integer", minimum: 1, maximum: 10, default: 5 } },
            { name: "seed", in: "query", schema: { type: "string" } },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": dynamicQuestionsPay,
        },
      },
      "/v1/civics128/question": {
        get: {
          summary: "One USCIS 2025 Civics question by number ($0.005, x402)",
          parameters: [{ name: "number", in: "query", required: true, schema: { type: "integer", minimum: 1, maximum: 128 } }],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": fixedPay("0.005"),
        },
      },
      "/v1/civics128/answer-check": {
        get: {
          summary: "Compare text against USCIS listed answers ($0.005, x402)",
          description: "Normalized comparison against official USCIS accepted answers. Not grading; USCIS accepts alternative phrasings and the officer decides.",
          parameters: [
            { name: "number", in: "query", required: true, schema: { type: "integer", minimum: 1, maximum: 128 } },
            { name: "answer", in: "query", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": fixedPay("0.005"),
        },
      },
      "/v1/civics128/rules": {
        get: {
          summary: "Quoted USCIS Civics test rules ($0.005, x402)",
          description: "Quotes USCIS Policy Manual rules. Not legal advice and does not decide eligibility.",
          parameters: [
            { name: "topic", in: "query", schema: { type: "string", enum: ["filing-date", "scoring", "65-20", "english-exceptions", "changing-answers"], default: "filing-date" } },
            { name: "filing_date", in: "query", schema: { type: "string", format: "date" }, description: "Optional YYYY-MM-DD for filing-date topic" },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": fixedPay("0.005"),
        },
      },

      // Radio Tech (NCVEC Technician Class)
      "/v1/radiotech/sample": { get: freeOp("2 free NCVEC Technician Class ham radio questions") },
      "/v1/radiotech/questions": {
        get: {
          summary: "NCVEC 2026-2030 Technician ham radio questions ($0.05/question, x402)",
          parameters: [
            { name: "subelement", in: "query", schema: { type: "string", enum: ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T0", "all"], default: "all" } },
            { name: "group", in: "query", schema: { type: "string" }, description: "Optional 3-char group (e.g. T1A)" },
            { name: "n", in: "query", schema: { type: "integer", minimum: 1, maximum: 10, default: 5 } },
            { name: "seed", in: "query", schema: { type: "string" } },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": dynamicQuestionsPay,
        },
      },
      "/v1/radiotech/band-privileges": {
        get: {
          summary: "FCC Technician Class band privileges ($0.005, x402)",
          parameters: [{ name: "freq_mhz", in: "query", schema: { type: "number" }, description: "Optional frequency in MHz (omit for full table)" }],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": fixedPay("0.005"),
        },
      },
      "/v1/radiotech/rf-calc": {
        get: {
          summary: "Amateur radio RF calculator ($0.005, x402)",
          parameters: [
            { name: "op", in: "query", required: true, schema: { type: "string", enum: ["wavelength", "dipole", "ohms", "db"] } },
            { name: "freq_mhz", in: "query", schema: { type: "number" } },
            { name: "wavelength_m", in: "query", schema: { type: "number" } },
            { name: "e", in: "query", schema: { type: "number" } },
            { name: "i", in: "query", schema: { type: "number" } },
            { name: "r", in: "query", schema: { type: "number" } },
            { name: "p", in: "query", schema: { type: "number" } },
            { name: "power_ratio", in: "query", schema: { type: "number" } },
            { name: "db", in: "query", schema: { type: "number" } },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": fixedPay("0.005"),
        },
      },

      // USCG Nav Rules
      "/v1/navrules/sample": { get: freeOp("2 free USCG Navigation Rules sample questions") },
      "/v1/navrules/questions": {
        get: {
          summary: "USCG Navigation Rules practice questions ($0.05/question, x402)",
          description: "Inland and International Rules of the Road study questions. Exam study only, never for navigation.",
          parameters: [
            { name: "section", in: "query", schema: { type: "string", enum: ["inland", "steering", "lights", "sound", "general", "all"], default: "all" } },
            { name: "waters", in: "query", schema: { type: "string", enum: ["inland", "international", "both", "all"], default: "all" } },
            { name: "origin", in: "query", schema: { type: "string", enum: ["official", "original", "all"], default: "all" } },
            { name: "n", in: "query", schema: { type: "integer", minimum: 1, maximum: 10, default: 5 } },
            { name: "seed", in: "query", schema: { type: "string" } },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": dynamicQuestionsPay,
        },
      },
      "/v1/navrules/reference": {
        get: {
          summary: "USCG Navigation Rules quick-reference tables ($0.005, x402)",
          description: "Structured study tables (steering, lights, sound signals, exam modules). Exam study only, never for navigation.",
          parameters: [{ name: "topic", in: "query", schema: { type: "string" }, description: "Optional substring filter on table title" }],
          responses: { "200": { description: "OK" }, "402": pay402 },
          "x-payment-info": fixedPay("0.005"),
        },
      },

      // FCC GROL
      "/v1/grol/sample": { get: freeOp("2 free FCC GROL sample questions") },
      "/v1/grol/questions": {
        get: {
          summary: "FCC GROL Element 1 & 3 questions ($0.05/question, x402)",
          parameters: [
            { name: "element", in: "query", schema: { type: "string", enum: ["1", "3", "all"], default: "all" } },
            { name: "section", in: "query", schema: { type: "string", default: "all" }, description: "Subelement (e.g. e1-A..e3-Q) or all" },
            { name: "n", in: "query", schema: { type: "integer", minimum: 1, maximum: 10, default: 5 } },
            { name: "seed", in: "query", schema: { type: "string" } },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": dynamicQuestionsPay,
        },
      },
      "/v1/grol/question": {
        get: {
          summary: "One FCC GROL question by ID ($0.005, x402)",
          parameters: [{ name: "id", in: "query", required: true, schema: { type: "string" }, example: "3-10B4" }],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402, "404": { description: "Not found (not charged)" } },
          "x-payment-info": fixedPay("0.005"),
        },
      },
      "/v1/grol/structure": {
        get: {
          summary: "FCC GROL / MROP exam structure and pass marks ($0.005, x402)",
          parameters: [
            { name: "element", in: "query", schema: { type: "string", enum: ["1", "3", "all"], default: "all" }, description: "Optional filter to Element 1 or Element 3 (default all)" },
          ],
          responses: { "200": { description: "OK" }, "402": pay402 },
          "x-payment-info": fixedPay("0.005"),
        },
      },
      "/v1/grol/formula": {
        get: {
          summary: "FCC GROL electronics formula calculator ($0.005, x402)",
          parameters: [
            { name: "id", in: "query", required: true, schema: { type: "string", enum: ["xl", "xc", "resonance", "db-power", "db-voltage", "swr", "ohm"] } },
            { name: "f_hz", in: "query", schema: { type: "number" } },
            { name: "l_h", in: "query", schema: { type: "number" } },
            { name: "c_f", in: "query", schema: { type: "number" } },
            { name: "p1", in: "query", schema: { type: "number" } },
            { name: "p2", in: "query", schema: { type: "number" } },
            { name: "v1", in: "query", schema: { type: "number" } },
            { name: "v2", in: "query", schema: { type: "number" } },
            { name: "z1", in: "query", schema: { type: "number" } },
            { name: "z2", in: "query", schema: { type: "number" } },
            { name: "e", in: "query", schema: { type: "number" } },
            { name: "i", in: "query", schema: { type: "number" } },
            { name: "r", in: "query", schema: { type: "number" } },
            { name: "p", in: "query", schema: { type: "number" } },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": fixedPay("0.005"),
        },
      },
    },
  };
}

import { Hono } from "hono";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient, type FacilitatorClient } from "@x402/core/server";
import type { HTTPRequestContext } from "@x402/core/http";
import type { SupportedResponse } from "@x402/core/types";
import { declareDiscoveryExtension, bazaarResourceServerExtension } from "@x402/extensions/bazaar";
import { refrigerantData, questions, findRefrigerant, type Question } from "./data";
import { pressureAtTemp, tempAtPressure, summary, OutOfRange } from "./pt";
import { banks, bankTypes, bankSamples, type Bank, type PracticeQuestion } from "./banks";
import { SERVICE, buildOpenApiSpec } from "./openapi";
import { FAVICON_SVG, buildFaviconIco } from "./favicon";
import {
  refreshTfrs, validateTfrActiveParams, validateTfrHistoryParams, normalizeNotamId,
  queryActiveTfrs, queryTfrById, queryTfrHistory, queryTfrSample,
} from "./tfr";
import { parseTidesParams, fetchTidePredictions, tideSample } from "./tides";
import { parseBusinessDaysParams, runBusinessDays, businessDaysSample, YEARS_COVERED } from "./holidays";
import { parseMetarParams, fetchMetarTaf, metarSample } from "./metar";
import {
  civicsQuestions, parseCivicsQuestions, civicsQuestionsPrice, getCivicsQuestionsResponse,
  parseCivicsNumber, parseCivicsAnswerCheck, runCivicsAnswerCheck, runCivicsRules, civicsSample,
} from "./civics";
import {
  radioTechQuestions, parseRadioTechQuestions, radioTechQuestionsPrice, getRadioTechQuestionsResponse,
  runBandPrivileges, runRfCalc, radioTechSample,
} from "./radiotech";
import {
  navRulesQuestions, parseNavRulesQuestions, navRulesQuestionsPrice, getNavRulesQuestionsResponse,
  getNavRulesReference, navRulesSample,
} from "./navrules";
import {
  grolQuestions, grolReference, parseGrolQuestions, grolQuestionsPrice, getGrolQuestionsResponse,
  getGrolQuestionById, runGrolFormula, grolSample,
} from "./grol";

export type Env = {
  PAY_TO: string;
  FACILITATOR_URL: string;
  NETWORK: string;
  TFR_DB?: D1Database;
};

const PRICE_PT = "$0.005";
const PRICE_UTIL = "$0.005";
const PRICE_TFR = "$0.003";
const PRICE_TFR_HISTORY = "$0.005";
const PRICE_TIDES = "$0.002";
const PRICE_HOLIDAYS = "$0.002";
const PRICE_METAR = "$0.002";
const PRICE_PER_QUESTION = "$0.05";
const MAX_QUESTIONS = 10;
const DEFAULT_QUESTIONS = 5;
const QUESTIONS_PRICE_DESC = "$0.05 per question returned (default 5 questions = $0.25; max 10 per call = $0.50)";

const json = (c: any, body: unknown, status = 200) =>
  c.newResponse(JSON.stringify(body, null, 2), status, { "Content-Type": "application/json; charset=utf-8" });

const SECTION: Record<string, Question["section"]> = {
  core: "core", "1": "type1", type1: "type1", "2": "type2", type2: "type2", "3": "type3", type3: "type3",
};

type QuestionQuery = { error: string } | { error?: undefined; typeRaw: string; pool: Question[]; n: number };

function parseQuestions(url: string): QuestionQuery {
  const params = new URL(url).searchParams;
  const typeRaw = (params.get("type") || "all").toLowerCase();
  let pool = questions;
  if (typeRaw !== "all") {
    const sec = Object.hasOwn(SECTION, typeRaw) ? SECTION[typeRaw] : undefined;
    if (!sec) return { error: "type must be core, 1, 2, 3 or all" };
    pool = pool.filter((q) => q.section === sec);
  }
  if ((params.get("supplemental") || "true").toLowerCase() === "false") pool = pool.filter((q) => !q.supplemental);
  const values = params.getAll("n");
  const raw = values.length ? values[0] : undefined;
  let n = DEFAULT_QUESTIONS;
  if (raw !== undefined) {
    if (values.length !== 1 || !/^[0-9]+$/.test(raw)) return { error: `n must be a single integer from 1 to ${MAX_QUESTIONS}` };
    n = Number(raw);
  }
  if (!Number.isInteger(n) || n < 1 || n > MAX_QUESTIONS) return { error: `n must be an integer from 1 to ${MAX_QUESTIONS}` };
  return { typeRaw, pool, n: Math.min(n, pool.length) };
}

function questionsPrice(url: string): string {
  const q = parseQuestions(url);
  const count = q.error !== undefined ? DEFAULT_QUESTIONS : q.n;
  return `$${((count * 5) / 100).toFixed(2)}`;
}

type BankQuery = { error: string } | { error?: undefined; typeRaw: string; pool: PracticeQuestion[]; n: number };

function parseBank(bank: Bank, url: string): BankQuery {
  const params = new URL(url).searchParams;
  const typeRaw = (params.get("type") || "all").toLowerCase();
  let pool = bank.questions;
  if (typeRaw !== "all") {
    if (!Object.hasOwn(bank.sections, typeRaw)) {
      const types = bankTypes(bank);
      return { error: `type must be ${types.slice(0, -1).join(", ")} or all` };
    }
    pool = pool.filter((q) => q.section === typeRaw);
  }
  const values = params.getAll("n");
  const raw = values.length ? values[0] : undefined;
  let n = DEFAULT_QUESTIONS;
  if (raw !== undefined) {
    if (values.length !== 1 || !/^[0-9]+$/.test(raw)) return { error: `n must be a single integer from 1 to ${MAX_QUESTIONS}` };
    n = Number(raw);
  }
  if (!Number.isInteger(n) || n < 1 || n > MAX_QUESTIONS) return { error: `n must be an integer from 1 to ${MAX_QUESTIONS}` };
  return { typeRaw, pool, n: Math.min(n, pool.length) };
}

function bankPrice(bank: Bank, url: string): string {
  const q = parseBank(bank, url);
  const count = q.error !== undefined ? DEFAULT_QUESTIONS : q.n;
  return `$${((count * 5) / 100).toFixed(2)}`;
}

const SOURCES = [
  { what: "FAA Temporary Flight Restrictions", source: "FAA TFR feed (https://tfr.faa.gov/tfrapi/getTfrList and getWebText), US government public domain. Refreshed hourly into D1 snapshots. Informational only; not for flight planning." },
  { what: "NOAA Tide Predictions", source: "NOAA CO-OPS API (https://api.tidesandcurrents.noaa.gov), US government public domain. Astronomical predictions only; not for navigation." },
  { what: "US Federal Holidays & Business Days", source: "US Office of Personnel Management (OPM) Federal Holidays ICS (https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/holidays.ics), US government public domain. Covers 2021-2030 including weekend-observed dates." },
  { what: "Aviation METAR & TAF", source: "NOAA Aviation Weather Center (https://aviationweather.gov/api/data/metar and /taf), US government public domain. Cached 10 minutes. Not for flight planning." },
  { what: "Saturation pressures", source: `${refrigerantData.generated_with} (MIT license), http://www.coolprop.org/ — reference equations of state. Tables at 1 °F steps, linearly interpolated.` },
  { what: "R-454B", source: "CoolProp HEOS mixture R-32/R-1234yf at 68.9/31.1 wt%. Table limited to -59..133 °F." },
  { what: "Safety classes", source: "ASHRAE Standard 34, Designation and Safety Classification of Refrigerants." },
  { what: "GWP (100-year)", source: "EPA Technology Transitions GWP reference table (40 CFR 84.64), https://www.epa.gov/hfcs/technology-transitions-gwp-reference-table." },
  { what: "EPA 608 questions", source: "Original practice questions written for 608 Field Prep (https://608fieldprep.com), citing 40 CFR Part 82 Subpart F. Not from the EPA test bank." },
  { what: "EPA 609 questions", source: "Original MVAC practice questions written for 609 Field Prep (https://608fieldprep.com/609/), citing 40 CFR Part 82 Subpart B." },
  { what: "FAA Part 107 questions", source: "Original remote pilot practice questions written for Part 107 Field Prep (https://part107-prep-28h.pages.dev), citing 14 CFR Part 107. Not affiliated with the FAA." },
  { what: "USCIS 2025 Civics questions & rules", source: "Official USCIS 128 Civics Questions and Answers (M-1778, 09/25) and USCIS Policy Manual Vol. 12 Part E Ch. 2, US government public domain (17 U.S.C. 105)." },
  { what: "NCVEC Technician Class ham radio", source: "NCVEC 2026-2030 Technician Class (Element 2) Question Pool (public domain) and 47 CFR Part 97." },
  { what: "USCG Navigation Rules", source: "USCG NMC sample examinations Q100/Q300/Q301 and 33 CFR Parts 83-88 (public domain), plus original study questions. Exam study only, never for navigation." },
  { what: "FCC GROL Element 1 & 3", source: "FCC Commercial Operator License Examination Question Pools (DA 09-1417, public domain) and 47 CFR Parts 13 & 80." },
];

/**
 * Resilient facilitator wrapper that avoids Cloudflare Workers cross-request I/O errors
 * and falls back cleanly on transient /supported blips so unpaid 402 probes never return 500.
 */
class ResilientFacilitatorClient implements FacilitatorClient {
  private readonly inner: HTTPFacilitatorClient;
  private readonly network: `${string}:${string}`;
  private cachedSupported: SupportedResponse | null = null;

  constructor(url: string, network: `${string}:${string}`) {
    this.inner = new HTTPFacilitatorClient({ url });
    this.network = network;
  }

  async getSupported(): Promise<SupportedResponse> {
    if (this.cachedSupported) return this.cachedSupported;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.inner.getSupported();
        this.cachedSupported = res;
        return res;
      } catch {
        // retry once on transient facilitator error
      }
    }
    const fallback: SupportedResponse = {
      kinds: [{ x402Version: 2, scheme: "exact", network: this.network }],
      extensions: ["bazaar"],
      signers: {},
    };
    this.cachedSupported = fallback;
    return fallback;
  }

  verify(paymentPayload: any, paymentRequirements: any) {
    return this.inner.verify(paymentPayload, paymentRequirements);
  }

  settle(paymentPayload: any, paymentRequirements: any) {
    return this.inner.settle(paymentPayload, paymentRequirements);
  }
}

type CachedMw = {
  key: string;
  server: x402ResourceServer;
  initialized: boolean;
  mw: ReturnType<typeof paymentMiddleware>;
};

let cached: CachedMw | null = null;

function unpaidBody(price: string | ((ctx: HTTPRequestContext) => string), freeSample: string, extra: Record<string, unknown> = {}) {
  return async (context: HTTPRequestContext) => ({
    contentType: "application/json",
    body: {
      error: "payment_required",
      price: typeof price === "function" ? price(context) : price,
      how: "Pay via x402 (USDC on Base). See the PAYMENT-REQUIRED header.",
      free_sample: freeSample,
      docs: "/llms.txt",
      ...extra,
    },
  });
}

function buildMiddleware(env: Env): CachedMw {
  const payTo = env.PAY_TO;
  const network = (env.NETWORK || "eip155:8453") as `${string}:${string}`;
  const facilitatorUrl = env.FACILITATOR_URL || "https://facilitator.payai.network";
  const facilitator = new ResilientFacilitatorClient(facilitatorUrl, network);
  const server = new x402ResourceServer(facilitator)
    .register(network, new ExactEvmScheme())
    .registerExtension(bazaarResourceServerExtension);

  const ptExample = pressureAtTemp(findRefrigerant("R-410A")!, 40);
  const qExample = questions.find((q) => q.id === "C-001")!;

  const routes: Record<string, any> = {
    // FAA TFRs
    "GET /v1/tfr/active": {
      accepts: [{ scheme: "exact" as const, price: PRICE_TFR, network, payTo }],
      description: "Active FAA Temporary Flight Restrictions (TFRs) with normalized coordinates, radius, altitude, UTC times, and official FAA links. Filter by state and type.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["aviation", "faa", "tfr", "notam", "flight-restrictions"],
      extensions: declareDiscoveryExtension({
        input: { state: "NV" },
        inputSchema: { properties: { state: { type: "string", description: "2-letter US state code" }, type: { type: "string", description: "TFR type (SECURITY, VIP, HAZARDS, SPECIAL)" } } },
        output: { example: { count: 1, tfrs: [{ notam_id: "6/5418", state: "NV", type: "SECURITY", status: "active" }] } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_TFR, "/v1/tfr/sample"),
    },
    "GET /v1/tfr/history": {
      accepts: [{ scheme: "exact" as const, price: PRICE_TFR_HISTORY, network, payTo }],
      description: "Observed FAA TFR history from our hourly D1 snapshots, including expired TFRs. Filter by state, type, from, to, limit.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["aviation", "faa", "tfr", "history", "notam"],
      extensions: declareDiscoveryExtension({
        input: { state: "NV", limit: 20 },
        inputSchema: { properties: { state: { type: "string" }, type: { type: "string" }, from: { type: "string" }, to: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 200 } } },
        output: { example: { count: 1, tfrs: [{ notam_id: "6/5418", status: "active" }] } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_TFR_HISTORY, "/v1/tfr/sample"),
    },
    "GET /v1/tfr/:notam_id": {
      accepts: [{ scheme: "exact" as const, price: PRICE_TFR, network, payTo }],
      description: "Single FAA TFR and its observed version history by NOTAM ID (use dash or underscore, e.g. 6-5418).",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["aviation", "faa", "tfr", "notam"],
      extensions: declareDiscoveryExtension({
        pathParamsSchema: { properties: { notam_id: { type: "string", examples: ["6-5418"] } }, required: ["notam_id"] },
        output: { example: { tfr: { notam_id: "6/5418", state: "NV", type: "SECURITY" } } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_TFR, "/v1/tfr/sample"),
    },

    // NOAA Tides
    "GET /v1/tides": {
      accepts: [{ scheme: "exact" as const, price: PRICE_TIDES, network, payTo }],
      description: "NOAA CO-OPS high/low tide predictions (feet, MLLW, local time) by station ID or nearest station to lat/lon (3,502 US stations).",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["noaa", "tides", "marine", "coastal", "weather"],
      extensions: declareDiscoveryExtension({
        input: { station: "8518750", date: "2026-12-30", days: 1 },
        inputSchema: { properties: { station: { type: "string" }, lat: { type: "number" }, lon: { type: "number" }, date: { type: "string" }, days: { type: "integer", minimum: 1, maximum: 7 } } },
        output: { example: tideSample() },
      }),
      unpaidResponseBody: unpaidBody(PRICE_TIDES, "/v1/tides/sample"),
    },

    // US OPM Business Days & Holidays
    "GET /v1/us/business-days": {
      accepts: [{ scheme: "exact" as const, price: PRICE_HOLIDAYS, network, payTo }],
      description: `US federal holidays and business-day arithmetic (OPM rules, weekend-observed dates, ${YEARS_COVERED}): count, add, check, or list holidays.`,
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["us-holidays", "business-days", "opm", "calendar", "dates"],
      extensions: declareDiscoveryExtension({
        input: { op: "count", from: "2026-12-24", to: "2027-01-04" },
        inputSchema: { properties: { op: { type: "string", enum: ["count", "add", "check", "holidays"] }, from: { type: "string" }, to: { type: "string" }, date: { type: "string" }, n: { type: "integer" }, year: { type: "integer" } } },
        output: { example: businessDaysSample() },
      }),
      unpaidResponseBody: unpaidBody(PRICE_HOLIDAYS, "/v1/us/business-days/sample"),
    },

    // Aviation METAR/TAF
    "GET /v1/aviation/metar": {
      accepts: [{ scheme: "exact" as const, price: PRICE_METAR, network, payTo }],
      description: "Decoded aviation METAR weather observations (and optional TAF forecasts) for 1 to 10 ICAO airport IDs from AviationWeather.gov.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["aviation", "metar", "taf", "weather", "icao"],
      extensions: declareDiscoveryExtension({
        input: { ids: "KDEN,KJFK", taf: false },
        inputSchema: { properties: { ids: { type: "string", description: "1-10 comma-separated ICAO IDs" }, taf: { type: "boolean" } }, required: ["ids"] },
        output: { example: metarSample() },
      }),
      unpaidResponseBody: unpaidBody(PRICE_METAR, "/v1/aviation/metar/sample"),
    },

    // Refrigerants
    "GET /v1/refrigerants/:id/pt": {
      accepts: [{ scheme: "exact" as const, price: PRICE_PT, network, payTo }],
      description: "Refrigerant saturation pressure-temperature lookup: give temp_f to get psig (bubble and dew for blends), or psig to get saturation temperature. 16 refrigerants incl. R-22, R-134a, R-410A, R-32, R-454B, R-1234yf, R-404A, R-407C, R-290, R-744.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["refrigerant", "hvac", "pressure-temperature", "pt-chart"],
      extensions: declareDiscoveryExtension({
        input: { temp_f: 40 },
        inputSchema: { properties: { temp_f: { type: "number" }, psig: { type: "number" } } },
        pathParamsSchema: { properties: { id: { type: "string", examples: ["R-410A"] } }, required: ["id"] },
        output: { example: ptExample },
      }),
      unpaidResponseBody: unpaidBody(PRICE_PT, "/v1/refrigerants/R-410A/sample"),
    },

    // EPA 608
    "GET /v1/epa608/questions": {
      accepts: [{ scheme: "exact" as const, price: (ctx: HTTPRequestContext) => questionsPrice(ctx.adapter.getUrl()), network, payTo }],
      description: `EPA Section 608 practice questions (original content) with choices, correct answer, explanation and citation. Filter by type=core|1|2|3, choose n (1-${MAX_QUESTIONS}, default ${DEFAULT_QUESTIONS}). Price: $0.05 per question returned.`,
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["epa-608", "hvac", "certification", "practice-questions"],
      extensions: declareDiscoveryExtension({
        input: { type: "core", n: 5 },
        inputSchema: {
          properties: {
            type: { type: "string", enum: ["core", "1", "2", "3", "all"] },
            n: { type: "integer", minimum: 1, maximum: MAX_QUESTIONS, default: DEFAULT_QUESTIONS },
            seed: { type: "string" },
            supplemental: { type: "boolean" },
          },
        },
        output: { example: { type: "core", count: 1, questions: [qExample] } },
      }),
      unpaidResponseBody: unpaidBody((ctx) => questionsPrice(ctx.adapter.getUrl()), "/v1/epa608/sample", { price_per_question: PRICE_PER_QUESTION }),
    },

    // Civics 128
    "GET /v1/civics128/questions": {
      accepts: [{ scheme: "exact" as const, price: (ctx: HTTPRequestContext) => civicsQuestionsPrice(ctx.adapter.getUrl()), network, payTo }],
      description: "Official USCIS 2025 Naturalization Civics questions with all verbatim accepted answers (spoken open-ended, no multiple choice). $0.05 per question.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["uscis", "civics", "citizenship", "naturalization"],
      extensions: declareDiscoveryExtension({
        input: { section: "government", n: 5 },
        inputSchema: { properties: { section: { type: "string", enum: ["government", "history", "symbols", "all"] }, star: { type: "boolean" }, n: { type: "integer", minimum: 1, maximum: MAX_QUESTIONS, default: DEFAULT_QUESTIONS }, seed: { type: "string" } } },
        output: { example: { count: 1, format: "spoken_open_ended", questions: [civicsQuestions[0]] } },
      }),
      unpaidResponseBody: unpaidBody((ctx) => civicsQuestionsPrice(ctx.adapter.getUrl()), "/v1/civics128/sample", { price_per_question: PRICE_PER_QUESTION }),
    },
    "GET /v1/civics128/question": {
      accepts: [{ scheme: "exact" as const, price: PRICE_UTIL, network, payTo }],
      description: "Single official USCIS 2025 Civics question by number (1-128) with all accepted answers.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["uscis", "civics", "citizenship"],
      extensions: declareDiscoveryExtension({
        input: { number: 1 },
        inputSchema: { properties: { number: { type: "integer", minimum: 1, maximum: 128 } }, required: ["number"] },
        output: { example: { question: civicsQuestions[0] } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_UTIL, "/v1/civics128/sample"),
    },
    "GET /v1/civics128/answer-check": {
      accepts: [{ scheme: "exact" as const, price: PRICE_UTIL, network, payTo }],
      description: "Compare text against the official USCIS accepted-answer list (normalized). Not grading; USCIS accepts alternative phrasings and the officer decides.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["uscis", "civics", "citizenship"],
      extensions: declareDiscoveryExtension({
        input: { number: 1, answer: "Republic" },
        inputSchema: { properties: { number: { type: "integer", minimum: 1, maximum: 128 }, answer: { type: "string" } }, required: ["number", "answer"] },
        output: { example: { number: 1, listedMatch: true, acceptedAnswers: civicsQuestions[0].acceptedAnswers } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_UTIL, "/v1/civics128/sample"),
    },
    "GET /v1/civics128/rules": {
      accepts: [{ scheme: "exact" as const, price: PRICE_UTIL, network, payTo }],
      description: "Quoted USCIS Policy Manual civics test rules (filing-date, scoring, 65-20, english-exceptions, changing-answers). Not legal advice; does not decide eligibility.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["uscis", "civics", "rules"],
      extensions: declareDiscoveryExtension({
        input: { topic: "filing-date", filing_date: "2026-01-15" },
        inputSchema: { properties: { topic: { type: "string", enum: ["filing-date", "scoring", "65-20", "english-exceptions", "changing-answers"] }, filing_date: { type: "string" } } },
        output: { example: { topic: "filing-date", disclaimer: "These are quotations of USCIS rules for reference." } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_UTIL, "/v1/civics128/sample"),
    },

    // Radio Tech
    "GET /v1/radiotech/questions": {
      accepts: [{ scheme: "exact" as const, price: (ctx: HTTPRequestContext) => radioTechQuestionsPrice(ctx.adapter.getUrl()), network, payTo }],
      description: "Official NCVEC 2026-2030 Technician Class (Element 2) amateur radio exam questions. $0.05 per question.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["ham-radio", "amateur-radio", "ncvec", "fcc", "technician"],
      extensions: declareDiscoveryExtension({
        input: { subelement: "T1", n: 5 },
        inputSchema: { properties: { subelement: { type: "string" }, group: { type: "string" }, n: { type: "integer", minimum: 1, maximum: MAX_QUESTIONS, default: DEFAULT_QUESTIONS }, seed: { type: "string" } } },
        output: { example: { count: 1, questions: [radioTechQuestions[0]] } },
      }),
      unpaidResponseBody: unpaidBody((ctx) => radioTechQuestionsPrice(ctx.adapter.getUrl()), "/v1/radiotech/sample", { price_per_question: PRICE_PER_QUESTION }),
    },
    "GET /v1/radiotech/band-privileges": {
      accepts: [{ scheme: "exact" as const, price: PRICE_UTIL, network, payTo }],
      description: "FCC Technician Class amateur radio band privileges from 47 CFR Part 97 (Region 2), full table or by freq_mhz.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["ham-radio", "fcc", "band-plan", "frequencies"],
      extensions: declareDiscoveryExtension({
        input: { freq_mhz: 146.52 },
        inputSchema: { properties: { freq_mhz: { type: "number" } } },
        output: { example: { query_freq_mhz: 146.52, technician_authorized: true } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_UTIL, "/v1/radiotech/sample"),
    },
    "GET /v1/radiotech/rf-calc": {
      accepts: [{ scheme: "exact" as const, price: PRICE_UTIL, network, payTo }],
      description: "Amateur radio RF calculator: wavelength, half-wave dipole, Ohm's law, and power dB conversions.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["ham-radio", "rf", "calculator", "electronics"],
      extensions: declareDiscoveryExtension({
        input: { op: "wavelength", freq_mhz: 146.52 },
        inputSchema: { properties: { op: { type: "string", enum: ["wavelength", "dipole", "ohms", "db"] }, freq_mhz: { type: "number" } }, required: ["op"] },
        output: { example: { op: "wavelength", freq_mhz: 146.52, wavelength_m: 2.046086 } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_UTIL, "/v1/radiotech/sample"),
    },

    // Nav Rules
    "GET /v1/navrules/questions": {
      accepts: [{ scheme: "exact" as const, price: (ctx: HTTPRequestContext) => navRulesQuestionsPrice(ctx.adapter.getUrl()), network, payTo }],
      description: "USCG Inland & International Navigation Rules practice questions. Exam study only, never for navigation. $0.05 per question.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["uscg", "navigation-rules", "colregs", "maritime"],
      extensions: declareDiscoveryExtension({
        input: { section: "inland", n: 5 },
        inputSchema: { properties: { section: { type: "string", enum: ["inland", "steering", "lights", "sound", "general", "all"] }, waters: { type: "string", enum: ["inland", "international", "both", "all"] }, origin: { type: "string", enum: ["official", "original", "all"] }, n: { type: "integer", minimum: 1, maximum: MAX_QUESTIONS, default: DEFAULT_QUESTIONS }, seed: { type: "string" } } },
        output: { example: { count: 1, questions: [navRulesQuestions[0]], note: "Exam study only, never for navigation." } },
      }),
      unpaidResponseBody: unpaidBody((ctx) => navRulesQuestionsPrice(ctx.adapter.getUrl()), "/v1/navrules/sample", { price_per_question: PRICE_PER_QUESTION }),
    },
    "GET /v1/navrules/reference": {
      accepts: [{ scheme: "exact" as const, price: PRICE_UTIL, network, payTo }],
      description: "USCG Navigation Rules quick-reference study tables (steering, lights, sound signals, exam modules). Exam study only, never for navigation.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["uscg", "navigation-rules", "colregs", "reference"],
      extensions: declareDiscoveryExtension({
        input: { topic: "steering" },
        inputSchema: { properties: { topic: { type: "string" } } },
        output: { example: { count: 1, note: "Exam study only, never for navigation." } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_UTIL, "/v1/navrules/sample"),
    },

    // GROL
    "GET /v1/grol/questions": {
      accepts: [{ scheme: "exact" as const, price: (ctx: HTTPRequestContext) => grolQuestionsPrice(ctx.adapter.getUrl()), network, payTo }],
      description: "Official FCC GROL Element 1 & Element 3 question pools with citations. $0.05 per question.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["fcc", "grol", "mrop", "commercial-radio", "electronics"],
      extensions: declareDiscoveryExtension({
        input: { element: "1", n: 5 },
        inputSchema: { properties: { element: { type: "string", enum: ["1", "3", "all"] }, section: { type: "string" }, n: { type: "integer", minimum: 1, maximum: MAX_QUESTIONS, default: DEFAULT_QUESTIONS }, seed: { type: "string" } } },
        output: { example: { count: 1, questions: [grolQuestions[0]] } },
      }),
      unpaidResponseBody: unpaidBody((ctx) => grolQuestionsPrice(ctx.adapter.getUrl()), "/v1/grol/sample", { price_per_question: PRICE_PER_QUESTION }),
    },
    "GET /v1/grol/question": {
      accepts: [{ scheme: "exact" as const, price: PRICE_UTIL, network, payTo }],
      description: "Single official FCC GROL question by ID (e.g. 1-1A1 or 3-10B4).",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["fcc", "grol", "commercial-radio"],
      extensions: declareDiscoveryExtension({
        input: { id: "1-1A1" },
        inputSchema: { properties: { id: { type: "string" } }, required: ["id"] },
        output: { example: { question: grolQuestions[0] } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_UTIL, "/v1/grol/sample"),
    },
    "GET /v1/grol/structure": {
      accepts: [{ scheme: "exact" as const, price: PRICE_UTIL, network, payTo }],
      description: "FCC GROL and MROP exam structure, subelements, pool counts, and pass marks.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["fcc", "grol", "mrop"],
      extensions: declareDiscoveryExtension({
        input: { element: "all" },
        inputSchema: { properties: { element: { type: "string", enum: ["1", "3", "all"], default: "all" } } },
        output: { example: { exams: grolReference.exams, pools: grolReference.pools } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_UTIL, "/v1/grol/sample"),
    },
    "GET /v1/grol/formula": {
      accepts: [{ scheme: "exact" as const, price: PRICE_UTIL, network, payTo }],
      description: "FCC GROL electronics formula calculator: xl, xc, resonance, db-power, db-voltage, swr, ohm.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["fcc", "grol", "electronics", "calculator"],
      extensions: declareDiscoveryExtension({
        input: { id: "swr", z1: 50, z2: 100 },
        inputSchema: { properties: { id: { type: "string", enum: ["xl", "xc", "resonance", "db-power", "db-voltage", "swr", "ohm"] } }, required: ["id"] },
        output: { example: { id: "swr", z1: 50, z2: 100, swr: 2 } },
      }),
      unpaidResponseBody: unpaidBody(PRICE_UTIL, "/v1/grol/sample"),
    },
  };

  for (const bank of banks) {
    const firstType = Object.keys(bank.sections)[0];
    routes[`GET /v1/${bank.slug}/questions`] = {
      accepts: [{ scheme: "exact" as const, price: (ctx: HTTPRequestContext) => bankPrice(bank, ctx.adapter.getUrl()), network, payTo }],
      description: `${bank.summary} (original content) with choices, correct answer, explanation and citation. Filter by type=${bankTypes(bank).join("|")}, choose n (1-${MAX_QUESTIONS}, default ${DEFAULT_QUESTIONS}). Price: $0.05 per question returned.`,
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: bank.tags,
      extensions: declareDiscoveryExtension({
        input: { type: firstType, n: 5 },
        inputSchema: {
          properties: {
            type: { type: "string", enum: bankTypes(bank) },
            n: { type: "integer", minimum: 1, maximum: MAX_QUESTIONS, default: DEFAULT_QUESTIONS },
            seed: { type: "string" },
          },
        },
        output: { example: { type: firstType, count: 1, questions: [bankSamples(bank)[0]] } },
      }),
      unpaidResponseBody: unpaidBody((ctx) => bankPrice(bank, ctx.adapter.getUrl()), `/v1/${bank.slug}/sample`, { price_per_question: PRICE_PER_QUESTION }),
    };
  }

  // syncFacilitatorOnStart = false prevents prepareHttpServer from starting cross-request I/O promises!
  const mw = paymentMiddleware(routes, server, undefined, undefined, false);
  return { key: `${payTo}|${facilitatorUrl}|${network}`, server, initialized: false, mw };
}

/**
 * Validate paid-route parameters ONLY when a payment header is present,
 * so unpaid probes always reach HTTP 402 first (x402scan spec),
 * while paid requests with bad parameters are rejected with 400/404 BEFORE verification/settlement.
 */
function validatePaidRequest(c: any): Response | null {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") return null;
  let path = c.req.path;
  try { path = decodeURIComponent(path); } catch {}
  const clean = path.endsWith("/") && path.length > 1 ? path.slice(0, -1) : path;

  if (clean === "/v1/epa608/questions") {
    const q = parseQuestions(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  }
  for (const bank of banks) {
    if (clean === `/v1/${bank.slug}/questions`) {
      const q = parseBank(bank, c.req.url);
      if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
    }
  }
  const ptMatch = /^\/v1\/refrigerants\/([^/]+)\/pt$/.exec(clean);
  if (ptMatch) {
    const r = findRefrigerant(ptMatch[1]);
    if (!r) return json(c, { error: "unknown_refrigerant", see: "/v1/refrigerants" }, 404);
    const t = c.req.query("temp_f");
    const p = c.req.query("psig");
    if ((t === undefined) === (p === undefined)) {
      return json(c, { error: "bad_request", message: "Provide exactly one of temp_f or psig." }, 400);
    }
    try {
      if (t !== undefined) pressureAtTemp(r, Number(t)); else tempAtPressure(r, Number(p));
    } catch (e) {
      if (e instanceof OutOfRange) return json(c, { error: "out_of_range", message: e.message }, 400);
      throw e;
    }
  }
  if (clean === "/v1/tfr/active") {
    const q = validateTfrActiveParams(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  } else if (clean === "/v1/tfr/history") {
    const q = validateTfrHistoryParams(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  } else {
    const tfrMatch = /^\/v1\/tfr\/([^/]+)$/.exec(clean);
    if (tfrMatch && tfrMatch[1] !== "sample") {
      if (!normalizeNotamId(tfrMatch[1])) {
        return json(c, { error: "bad_request", message: "Invalid NOTAM id. Use format like 6-5418 or 6_5418." }, 400);
      }
    }
  }
  if (clean === "/v1/tides") {
    const q = parseTidesParams(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  }
  if (clean === "/v1/us/business-days") {
    const q = parseBusinessDaysParams(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  }
  if (clean === "/v1/aviation/metar") {
    const q = parseMetarParams(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  }
  if (clean === "/v1/civics128/questions") {
    const q = parseCivicsQuestions(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  }
  if (clean === "/v1/civics128/question") {
    const q = parseCivicsNumber(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  }
  if (clean === "/v1/civics128/answer-check") {
    const q = parseCivicsAnswerCheck(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  }
  if (clean === "/v1/civics128/rules") {
    const r = runCivicsRules(c.req.url);
    if (r.status === 400) return json(c, r.body, 400);
  }
  if (clean === "/v1/radiotech/questions") {
    const q = parseRadioTechQuestions(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  }
  if (clean === "/v1/radiotech/band-privileges") {
    const r = runBandPrivileges(c.req.url);
    if (r.status === 400) return json(c, r.body, 400);
  }
  if (clean === "/v1/radiotech/rf-calc") {
    const r = runRfCalc(c.req.url);
    if (r.status === 400) return json(c, r.body, 400);
  }
  if (clean === "/v1/navrules/questions") {
    const q = parseNavRulesQuestions(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  }
  if (clean === "/v1/grol/questions") {
    const q = parseGrolQuestions(c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  }
  if (clean === "/v1/grol/question") {
    const r = getGrolQuestionById(c.req.url);
    if (r.status !== 200) return json(c, r.body, r.status);
  }
  if (clean === "/v1/grol/formula") {
    const r = runGrolFormula(c.req.url);
    if (r.status === 400) return json(c, r.body, 400);
  }
  return null;
}

const app = new Hono<{ Bindings: Env }>();

app.use("*", async (c, next) => {
  await next();
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Access-Control-Allow-Headers", "Content-Type, PAYMENT-SIGNATURE, X-PAYMENT");
  c.header("Access-Control-Expose-Headers", "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE, EXTENSION-RESPONSES");
});

app.use("/v1/*", async (c, next) => {
  let reqPath = c.req.path;
  try { reqPath = decodeURIComponent(reqPath); } catch {}
  const cleanPath = reqPath.endsWith("/") && reqPath.length > 1 ? reqPath.slice(0, -1) : reqPath;
  // Bypass x402 middleware for free /v1/ routes (prevents /v1/tfr/:notam_id from matching /v1/tfr/sample)
  if (
    cleanPath === "/v1/sources" ||
    cleanPath === "/v1/refrigerants" ||
    cleanPath.endsWith("/sample") ||
    /^\/v1\/refrigerants\/[^/]+$/.test(cleanPath)
  ) {
    return next();
  }
  const hasPayment = Boolean(c.req.header("payment-signature") || c.req.header("x-payment"));
  if (hasPayment) {
    const rejected = validatePaidRequest(c);
    if (rejected) return rejected;
  }

  const key = `${c.env.PAY_TO}|${c.env.FACILITATOR_URL || "https://facilitator.payai.network"}|${c.env.NETWORK || "eip155:8453"}`;
  if (!cached || cached.key !== key) cached = buildMiddleware(c.env);
  if (!cached.initialized) {
    // Initialize inside THIS request's I/O context (never sharing an in-flight Promise across requests)
    await cached.server.initialize();
    cached.initialized = true;
  }
  return cached.mw(c, next);
});

function base(c: any) {
  const u = new URL(c.req.url);
  return `${u.protocol}//${u.host}`;
}

// Favicon routes
app.get("/favicon.ico", (c) => {
  const bytes = buildFaviconIco();
  return c.newResponse(bytes.buffer as ArrayBuffer, 200, {
    "Content-Type": "image/x-icon",
    "Cache-Control": "public, max-age=86400",
  });
});
app.get("/favicon.svg", (c) =>
  c.newResponse(FAVICON_SVG, 200, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=86400" }),
);

// Index, Health, Sources
app.get("/", (c) =>
  json(c, {
    service: SERVICE,
    description:
      "Pay-per-request public data and technical reference API using x402 (USDC on Base): FAA TFRs, NOAA tides, US OPM business days, decoded METAR/TAF, refrigerant PT tables, and certification study datasets.",
    payment: { protocol: "x402", version: 2, scheme: "exact", network: c.env.NETWORK || "eip155:8453", asset: "USDC", payTo: c.env.PAY_TO },
    endpoints: {
      free: {
        "GET /": "this index",
        "GET /health": "health check",
        "GET /llms.txt": "human/agent readable docs",
        "GET /openapi.json": "OpenAPI 3.1 description",
        "GET /v1/sources": "data sources and licenses",
        "GET /v1/tfr/sample": "free FAA TFR sample",
        "GET /v1/tides/sample": "free NOAA tide sample",
        "GET /v1/us/business-days/sample": "free OPM business-days sample",
        "GET /v1/aviation/metar/sample": "free decoded METAR sample",
        "GET /v1/refrigerants": "list of refrigerants",
        "GET /v1/refrigerants/{id}": "refrigerant metadata",
        "GET /v1/refrigerants/{id}/sample": "free PT sample at 40 °F",
        "GET /v1/epa608/sample": "2 free EPA 608 sample questions",
        ...Object.fromEntries(banks.map((bank) => [`GET /v1/${bank.slug}/sample`, `2 free ${bank.name} sample questions`])),
        "GET /v1/civics128/sample": "2 free USCIS 2025 Civics questions",
        "GET /v1/radiotech/sample": "2 free NCVEC Technician ham radio questions",
        "GET /v1/navrules/sample": "2 free USCG Navigation Rules questions",
        "GET /v1/grol/sample": "2 free FCC GROL questions",
      },
      paid: {
        "GET /v1/tfr/active?state=&type=": `${PRICE_TFR} per call`,
        "GET /v1/tfr/{notam_id}": `${PRICE_TFR} per call`,
        "GET /v1/tfr/history?state=&type=&from=&to=&limit=": `${PRICE_TFR_HISTORY} per call`,
        "GET /v1/tides?station=|lat=&lon=&date=&days=": `${PRICE_TIDES} per call`,
        "GET /v1/us/business-days?op=count|add|check|holidays&...": `${PRICE_HOLIDAYS} per call`,
        "GET /v1/aviation/metar?ids=KDEN,KJFK&taf=false": `${PRICE_METAR} per call`,
        "GET /v1/refrigerants/{id}/pt?temp_f=|psig=": `${PRICE_PT} per call`,
        "GET /v1/epa608/questions?type=core|1|2|3|all&n=": QUESTIONS_PRICE_DESC,
        ...Object.fromEntries(banks.map((bank) => [`GET /v1/${bank.slug}/questions?type=${bankTypes(bank).join("|")}&n=`, QUESTIONS_PRICE_DESC])),
        "GET /v1/civics128/questions?section=government|history|symbols|all&star=&n=": QUESTIONS_PRICE_DESC,
        "GET /v1/civics128/question?number=1..128": `${PRICE_UTIL} per call`,
        "GET /v1/civics128/answer-check?number=&answer=": `${PRICE_UTIL} per call`,
        "GET /v1/civics128/rules?topic=&filing_date=": `${PRICE_UTIL} per call`,
        "GET /v1/radiotech/questions?subelement=&group=&n=": QUESTIONS_PRICE_DESC,
        "GET /v1/radiotech/band-privileges?freq_mhz=": `${PRICE_UTIL} per call`,
        "GET /v1/radiotech/rf-calc?op=wavelength|dipole|ohms|db&...": `${PRICE_UTIL} per call`,
        "GET /v1/navrules/questions?section=&waters=&origin=&n=": QUESTIONS_PRICE_DESC,
        "GET /v1/navrules/reference?topic=": `${PRICE_UTIL} per call`,
        "GET /v1/grol/questions?element=1|3|all&section=&n=": QUESTIONS_PRICE_DESC,
        "GET /v1/grol/question?id=": `${PRICE_UTIL} per call`,
        "GET /v1/grol/structure": `${PRICE_UTIL} per call`,
        "GET /v1/grol/formula?id=xl|xc|resonance|db-power|db-voltage|swr|ohm&...": `${PRICE_UTIL} per call`,
      },
    },
  }),
);

app.get("/health", (c) =>
  json(c, {
    ok: true,
    service: SERVICE,
    refrigerants: refrigerantData.refrigerants.length,
    questions: questions.length,
    ...Object.fromEntries(banks.map((bank) => [bank.slug, bank.questions.length])),
    civics128: civicsQuestions.length,
    radiotech: radioTechQuestions.length,
    navrules: navRulesQuestions.length,
    grol: grolQuestions.length,
    tfr_db_bound: Boolean(c.env.TFR_DB),
  }),
);

app.get("/v1/sources", (c) => json(c, { sources: SOURCES }));

// --- FAA TFR routes (sample, active, history BEFORE :notam_id!) ---
app.get("/v1/tfr/sample", async (c) => json(c, await queryTfrSample(c.env.TFR_DB)));

app.get("/v1/tfr/active", async (c) => {
  const q = validateTfrActiveParams(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  if (!c.env.TFR_DB) return json(c, { error: "service_unavailable", message: "TFR database not configured. Not charged." }, 503);
  const res = await queryActiveTfrs(c.env.TFR_DB, q.state, q.type);
  return json(c, res.body, res.status);
});

app.get("/v1/tfr/history", async (c) => {
  const q = validateTfrHistoryParams(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  if (!c.env.TFR_DB) return json(c, { error: "service_unavailable", message: "TFR database not configured. Not charged." }, 503);
  const res = await queryTfrHistory(c.env.TFR_DB, q);
  return json(c, res.body, res.status);
});

app.get("/v1/tfr/:notam_id", async (c) => {
  if (!c.env.TFR_DB) return json(c, { error: "service_unavailable", message: "TFR database not configured. Not charged." }, 503);
  const res = await queryTfrById(c.env.TFR_DB, c.req.param("notam_id"));
  return json(c, res.body, res.status);
});

// --- NOAA Tides ---
app.get("/v1/tides/sample", (c) => json(c, tideSample()));
app.get("/v1/tides", async (c) => {
  const q = parseTidesParams(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  const res = await fetchTidePredictions(q);
  return json(c, res.body, res.status);
});

// --- US OPM Business Days ---
app.get("/v1/us/business-days/sample", (c) => json(c, businessDaysSample()));
app.get("/v1/us/business-days", (c) => {
  const q = parseBusinessDaysParams(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  const res = runBusinessDays(q);
  return json(c, res.body, res.status);
});

// --- Aviation METAR/TAF ---
app.get("/v1/aviation/metar/sample", (c) => json(c, metarSample()));
app.get("/v1/aviation/metar", async (c) => {
  const q = parseMetarParams(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  const res = await fetchMetarTaf(q);
  return json(c, res.body, res.status);
});

// --- Refrigerants ---
app.get("/v1/refrigerants", (c) =>
  json(c, {
    count: refrigerantData.refrigerants.length,
    units: { pressure: "psig (psia = psig + 14.6959)", temperature: "degF" },
    price_per_pt_call: PRICE_PT,
    refrigerants: refrigerantData.refrigerants.map(summary),
  }),
);

app.get("/v1/refrigerants/:id/sample", (c) => {
  const r = findRefrigerant(c.req.param("id"));
  if (!r) return json(c, { error: "unknown_refrigerant", see: "/v1/refrigerants" }, 404);
  return json(c, { sample: true, ...pressureAtTemp(r, 40), paid_endpoint: `/v1/refrigerants/${r.id}/pt?temp_f=... or ?psig=...`, price: PRICE_PT });
});

app.get("/v1/refrigerants/:id", (c) => {
  const r = findRefrigerant(c.req.param("id"));
  if (!r) return json(c, { error: "unknown_refrigerant", see: "/v1/refrigerants" }, 404);
  return json(c, summary(r));
});

app.get("/v1/refrigerants/:id/pt", (c) => {
  const r = findRefrigerant(c.req.param("id"));
  if (!r) return json(c, { error: "unknown_refrigerant", see: "/v1/refrigerants" }, 404);
  const t = c.req.query("temp_f");
  const p = c.req.query("psig");
  if ((t === undefined) === (p === undefined)) {
    return json(c, { error: "bad_request", message: "Provide exactly one of temp_f or psig." }, 400);
  }
  try {
    const res = t !== undefined ? pressureAtTemp(r, Number(t)) : tempAtPressure(r, Number(p));
    return json(c, { ...res, source: refrigerantData.generated_with });
  } catch (e) {
    if (e instanceof OutOfRange) return json(c, { error: "out_of_range", message: e.message }, 400);
    throw e;
  }
});

// --- EPA 608 & existing banks ---
function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashStr(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

app.get("/v1/epa608/sample", (c) =>
  json(c, {
    sample: true,
    bank_size: questions.length,
    sections: Object.fromEntries(["core", "type1", "type2", "type3"].map((s) => [s, questions.filter((q) => q.section === s).length])),
    questions: [questions.find((q) => q.id === "C-001"), questions.find((q) => q.section === "type2")],
    paid_endpoint: "/v1/epa608/questions?type=core|1|2|3&n=1..10",
    price: PRICE_PER_QUESTION,
    price_unit: "per question",
  }),
);

app.get("/v1/epa608/questions", (c) => {
  const q = parseQuestions(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  const { typeRaw, pool, n } = q;
  const seed = c.req.query("seed");
  const rnd = seed !== undefined ? mulberry32(hashStr(seed)) : Math.random;
  const arr = pool.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return json(c, {
    type: typeRaw,
    count: n,
    pool_size: pool.length,
    questions: arr.slice(0, n).map((q) => ({ ...q, answer: q.choices[q.answerIndex] })),
    note: "Original practice questions, not from the EPA test bank. supplemental=true marks AIM Act field knowledge.",
  });
});

for (const bank of banks) {
  app.get(`/v1/${bank.slug}/sample`, (c) =>
    json(c, {
      sample: true,
      bank_size: bank.questions.length,
      sections: Object.fromEntries(Object.keys(bank.sections).map((section) => [section, bank.questions.filter((q) => q.section === section).length])),
      questions: bankSamples(bank),
      paid_endpoint: `/v1/${bank.slug}/questions?type=${bankTypes(bank).join("|")}&n=1..10`,
      price: PRICE_PER_QUESTION,
      price_unit: "per question",
    }),
  );

  app.get(`/v1/${bank.slug}/questions`, (c) => {
    const q = parseBank(bank, c.req.url);
    if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
    const { typeRaw, pool, n } = q;
    const seed = c.req.query("seed");
    const rnd = seed !== undefined ? mulberry32(hashStr(seed)) : Math.random;
    const arr = pool.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return json(c, {
      type: typeRaw,
      count: n,
      pool_size: pool.length,
      questions: arr.slice(0, n).map((item) => ({ ...item, answer: item.choices[item.answerIndex] })),
      note: bank.note,
    });
  });
}

// --- Civics 128 ---
app.get("/v1/civics128/sample", (c) => json(c, civicsSample()));
app.get("/v1/civics128/questions", (c) => {
  const q = parseCivicsQuestions(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  return json(c, getCivicsQuestionsResponse(q));
});
app.get("/v1/civics128/question", (c) => {
  const q = parseCivicsNumber(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  return json(c, { format: "spoken_open_ended", question: q.question, note: "Official USCIS 2025 civics question with verbatim accepted answers." });
});
app.get("/v1/civics128/answer-check", (c) => {
  const q = parseCivicsAnswerCheck(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  return json(c, runCivicsAnswerCheck(q.question, q.answer));
});
app.get("/v1/civics128/rules", (c) => {
  const r = runCivicsRules(c.req.url);
  return json(c, r.body, r.status);
});

// --- Radio Tech ---
app.get("/v1/radiotech/sample", (c) => json(c, radioTechSample()));
app.get("/v1/radiotech/questions", (c) => {
  const q = parseRadioTechQuestions(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  return json(c, getRadioTechQuestionsResponse(q));
});
app.get("/v1/radiotech/band-privileges", (c) => {
  const r = runBandPrivileges(c.req.url);
  return json(c, r.body, r.status);
});
app.get("/v1/radiotech/rf-calc", (c) => {
  const r = runRfCalc(c.req.url);
  return json(c, r.body, r.status);
});

// --- USCG Nav Rules ---
app.get("/v1/navrules/sample", (c) => json(c, navRulesSample()));
app.get("/v1/navrules/questions", (c) => {
  const q = parseNavRulesQuestions(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  return json(c, getNavRulesQuestionsResponse(q));
});
app.get("/v1/navrules/reference", (c) => json(c, getNavRulesReference(c.req.url)));

// --- FCC GROL ---
app.get("/v1/grol/sample", (c) => json(c, grolSample()));
app.get("/v1/grol/questions", (c) => {
  const q = parseGrolQuestions(c.req.url);
  if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
  return json(c, getGrolQuestionsResponse(q));
});
app.get("/v1/grol/question", (c) => {
  const r = getGrolQuestionById(c.req.url);
  return json(c, r.body, r.status);
});
app.get("/v1/grol/structure", (c) => {
  const el = (c.req.query("element") || "all").trim().toLowerCase();
  if (el !== "all" && el !== "1" && el !== "3") return json(c, { error: "bad_request", message: "element must be 1, 3, or all" }, 400);
  if (el === "all") return json(c, grolReference);
  const num = Number(el);
  const subelements = Object.fromEntries(Object.entries(grolReference.subelements).filter(([, v]: any) => v.element === num));
  return json(c, { ...grolReference, filter_element: num, subelements });
});
app.get("/v1/grol/formula", (c) => {
  const r = runGrolFormula(c.req.url);
  return json(c, r.body, r.status);
});

// --- Docs ---
app.get("/llms.txt", (c) => {
  const b = base(c);
  const txt = `# ${SERVICE}

> Pay-per-request public data and technical reference API using x402 (HTTP 402, USDC on Base eip155:8453, "exact" scheme). No accounts or API keys.

## General Public-Data Endpoints (Paid)

- GET ${b}/v1/tfr/active?state=NV&type=SECURITY — Active FAA TFRs from hourly snapshots (${PRICE_TFR}). Free sample: /v1/tfr/sample.
- GET ${b}/v1/tfr/{notam_id} — One FAA TFR and observed versions, e.g. /v1/tfr/6-5418 (${PRICE_TFR}).
- GET ${b}/v1/tfr/history?state=&type=&from=&to=&limit= — Observed FAA TFR history including expired TFRs (${PRICE_TFR_HISTORY}).
- GET ${b}/v1/tides?station=8518750&date=2026-12-30&days=1 (or ?lat=&lon=) — NOAA high/low tide predictions (${PRICE_TIDES}). Free sample: /v1/tides/sample.
- GET ${b}/v1/us/business-days?op=count|add|check|holidays&... — US federal holidays & business days, OPM rules ${YEARS_COVERED} (${PRICE_HOLIDAYS}). Free sample: /v1/us/business-days/sample.
- GET ${b}/v1/aviation/metar?ids=KDEN,KJFK&taf=false — Decoded METAR & optional TAF for 1-10 ICAO IDs (${PRICE_METAR}). Free sample: /v1/aviation/metar/sample.

## Technical Reference & Study Endpoints (Paid)

- GET ${b}/v1/refrigerants/{id}/pt?temp_f=40 (or ?psig=118) — Refrigerant saturation PT lookup (${PRICE_PT}). Free sample: /v1/refrigerants/R-410A/sample.
- GET ${b}/v1/epa608/questions?type=core|1|2|3|all&n=5&seed= — EPA 608 practice questions (${QUESTIONS_PRICE_DESC}). Free sample: /v1/epa608/sample.
${banks.map((bank) => `- GET ${b}/v1/${bank.slug}/questions?type=${bankTypes(bank).join("|")}&n=5&seed= — ${bank.summary} (${QUESTIONS_PRICE_DESC}). Free sample: /v1/${bank.slug}/sample.`).join("\n")}
- GET ${b}/v1/civics128/questions?section=government|history|symbols|all&star=&n=5 — Official USCIS 2025 Civics questions, spoken open-ended, no multiple choice (${QUESTIONS_PRICE_DESC}). Free sample: /v1/civics128/sample.
- GET ${b}/v1/civics128/question?number=1..128 — One USCIS Civics question (${PRICE_UTIL}).
- GET ${b}/v1/civics128/answer-check?number=1&answer=Republic — Normalized comparison against official USCIS accepted answers; not grading (${PRICE_UTIL}).
- GET ${b}/v1/civics128/rules?topic=filing-date|scoring|65-20|english-exceptions|changing-answers&filing_date= — Quoted USCIS rules; not legal advice (${PRICE_UTIL}).
- GET ${b}/v1/radiotech/questions?subelement=T1..T0|group=T1A..T0C|all&n=5 — NCVEC 2026-2030 Technician ham radio questions (${QUESTIONS_PRICE_DESC}). Free sample: /v1/radiotech/sample.
- GET ${b}/v1/radiotech/band-privileges?freq_mhz=146.52 — FCC Technician band privileges (${PRICE_UTIL}).
- GET ${b}/v1/radiotech/rf-calc?op=wavelength|dipole|ohms|db&... — Amateur radio RF calculator (${PRICE_UTIL}).
- GET ${b}/v1/navrules/questions?section=inland|steering|lights|sound|general|all&waters=&origin=&n=5 — USCG Navigation Rules questions; exam study only, never for navigation (${QUESTIONS_PRICE_DESC}). Free sample: /v1/navrules/sample.
- GET ${b}/v1/navrules/reference?topic= — USCG Navigation Rules study tables (${PRICE_UTIL}).
- GET ${b}/v1/grol/questions?element=1|3|all&section=&n=5 — FCC GROL Element 1 & 3 questions (${QUESTIONS_PRICE_DESC}). Free sample: /v1/grol/sample.
- GET ${b}/v1/grol/question?id=3-10B4 — One FCC GROL question (${PRICE_UTIL}).
- GET ${b}/v1/grol/structure — FCC GROL/MROP exam structure and pass marks (${PRICE_UTIL}).
- GET ${b}/v1/grol/formula?id=xl|xc|resonance|db-power|db-voltage|swr|ohm&... — FCC GROL electronics calculator (${PRICE_UTIL}).

## Free Endpoints

- GET ${b}/ — service index
- GET ${b}/health — health check
- GET ${b}/openapi.json — OpenAPI 3.1 spec
- GET ${b}/v1/sources — data sources and licenses
- GET ${b}/v1/tfr/sample — free FAA TFR sample
- GET ${b}/v1/tides/sample — free NOAA tide sample
- GET ${b}/v1/us/business-days/sample — free US OPM business days sample
- GET ${b}/v1/aviation/metar/sample — free decoded METAR sample
- GET ${b}/v1/refrigerants — refrigerant catalog
- GET ${b}/v1/refrigerants/{id}/sample — free refrigerant PT sample
- GET ${b}/v1/epa608/sample — 2 free EPA 608 sample questions
${banks.map((bank) => `- GET ${b}/v1/${bank.slug}/sample — 2 free ${bank.name} sample questions`).join("\n")}
- GET ${b}/v1/civics128/sample — 2 free USCIS Civics 128 questions
- GET ${b}/v1/radiotech/sample — 2 free NCVEC Technician ham radio questions
- GET ${b}/v1/navrules/sample — 2 free USCG Navigation Rules questions
- GET ${b}/v1/grol/sample — 2 free FCC GROL questions

## How to Pay

1. Call any paid endpoint without a payment header to receive HTTP 402 with PAYMENT-REQUIRED (base64 JSON).
2. Sign the x402 payment (USDC on Base) and retry with PAYMENT-SIGNATURE.
3. Bad parameters or upstream failures on paid requests return 400/404/503 without charging/settlement.

## Sources

${SOURCES.map((s) => `- ${s.what}: ${s.source}`).join("\n")}
`;
  return c.text(txt);
});

app.get("/openapi.json", (c) => c.json(buildOpenApiSpec(base(c))));

app.notFound((c) => json(c, { error: "not_found", see: "/llms.txt" }, 404));

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (!env.TFR_DB) return;
    ctx.waitUntil(refreshTfrs(env.TFR_DB, 25));
  },
};

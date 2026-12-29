import { Hono } from "hono";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import type { HTTPRequestContext } from "@x402/core/http";
import { declareDiscoveryExtension, bazaarResourceServerExtension } from "@x402/extensions/bazaar";
import { refrigerantData, questions, findRefrigerant, type Question } from "./data";
import { pressureAtTemp, tempAtPressure, summary, OutOfRange } from "./pt";
import { banks, bankTypes, bankSamples, type Bank, type PracticeQuestion } from "./banks";

type Env = {
  PAY_TO: string;
  FACILITATOR_URL: string;
  NETWORK: string;
};

const PRICE_PT = "$0.005";
const PRICE_PER_QUESTION = "$0.05";
const MAX_QUESTIONS = 10;
const DEFAULT_QUESTIONS = 5;
const QUESTIONS_PRICE_DESC = `$0.05 per question returned (default 5 questions = $0.25; max 10 per call = $0.50)`;

const json = (c: any, body: unknown, status = 200) =>
  c.newResponse(JSON.stringify(body, null, 2), status, { "Content-Type": "application/json; charset=utf-8" });

const SECTION: Record<string, Question["section"]> = { core: "core", "1": "type1", type1: "type1", "2": "type2", type2: "type2", "3": "type3", type3: "type3" };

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
  if (q.error !== undefined) throw new Error(q.error);
  return `$${(q.n * 5 / 100).toFixed(2)}`;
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
  if (q.error !== undefined) throw new Error(q.error);
  return `$${(q.n * 5 / 100).toFixed(2)}`;
}

const SERVICE = "Ari Refrigerant & Exam Data"; // x402 serviceName limit: 32 characters
const TAGS = ["refrigerant", "hvac", "pressure-temperature", "epa-608", "data"];

const SOURCES = [
  {
    what: "Saturation pressures",
    source: `${refrigerantData.generated_with} (MIT license), http://www.coolprop.org/ — reference equations of state. Tables at 1 °F steps, linearly interpolated.`,
  },
  {
    what: "R-454B",
    source: "CoolProp HEOS mixture R-32/R-1234yf at 68.9/31.1 wt%. Table limited to -59..133 °F because the CoolProp mixture solver fails at some higher temperatures.",
  },
  {
    what: "Safety classes",
    source: "ASHRAE Standard 34, Designation and Safety Classification of Refrigerants.",
  },
  {
    what: "GWP (100-year)",
    source: "EPA Technology Transitions GWP reference table (40 CFR 84.64), https://www.epa.gov/hfcs/technology-transitions-gwp-reference-table — IPCC AR4 (2007) / WMO 2022 values, blends calculated. R-22, R-12 and R-123 (ozone-depleting, not in that table): IPCC AR4.",
  },
  {
    what: "EPA 608 questions",
    source: "Original practice questions written for 608 Field Prep (https://608fieldprep.com), each with an explanation and a citation to the underlying rule or standard (e.g. 40 CFR Part 82 Subpart F). Not from the EPA test bank.",
  },
  {
    what: "EPA 609 questions",
    source: "Original motor vehicle air conditioning (MVAC) practice questions written for 609 Field Prep (https://608fieldprep.com/609/), each with an explanation and a citation to the underlying rule or standard (e.g. 40 CFR Part 82 Subpart B). Not from an EPA or certification program test bank.",
  },
  {
    what: "FAA Part 107 questions",
    source: "Original remote pilot practice questions written for Part 107 Field Prep (https://part107-prep-28h.pages.dev), each with an explanation and a citation to the underlying rule or standard (e.g. 14 CFR Part 107). Not from the FAA knowledge test. Not affiliated with the FAA.",
  },
];

const app = new Hono<{ Bindings: Env }>();

app.use("*", async (c, next) => {
  await next();
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Access-Control-Allow-Headers", "Content-Type, PAYMENT-SIGNATURE, X-PAYMENT");
  c.header("Access-Control-Expose-Headers", "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE, EXTENSION-RESPONSES");
});

let cached: { key: string; mw: ReturnType<typeof paymentMiddleware> } | null = null;

function buildMiddleware(env: Env) {
  const payTo = env.PAY_TO;
  const network = (env.NETWORK || "eip155:8453") as `${string}:${string}`;
  const facilitator = new HTTPFacilitatorClient({ url: env.FACILITATOR_URL || "https://facilitator.payai.network" });
  const server = new x402ResourceServer(facilitator)
    .register(network, new ExactEvmScheme())
    .registerExtension(bazaarResourceServerExtension);

  const ptExample = pressureAtTemp(findRefrigerant("R-410A")!, 40);
  const qExample = questions.find((q) => q.id === "C-001")!;

  const routes = {
    "GET /v1/refrigerants/:id/pt": {
      accepts: [{ scheme: "exact" as const, price: PRICE_PT, network, payTo }],
      description:
        "Refrigerant saturation pressure-temperature lookup: give temp_f to get psig (bubble and dew for blends), or psig to get saturation temperature. 16 refrigerants incl. R-22, R-134a, R-410A, R-32, R-454B, R-1234yf, R-404A, R-407C, R-290, R-744.",
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["refrigerant", "hvac", "pressure-temperature", "pt-chart"],
      extensions: declareDiscoveryExtension({
        input: { temp_f: 40 },
        inputSchema: {
          properties: {
            temp_f: { type: "number", description: "Saturation temperature in °F (use either temp_f or psig)" },
            psig: { type: "number", description: "Gauge pressure in psig (use either temp_f or psig)" },
          },
        },
        pathParamsSchema: {
          properties: { id: { type: "string", description: "Refrigerant id, e.g. R-410A", examples: ["R-410A"] } },
          required: ["id"],
        },
        output: { example: ptExample },
      }),
      unpaidResponseBody: async () => ({
        contentType: "application/json",
        body: {
          error: "payment_required",
          price: PRICE_PT,
          how: "Pay via x402 (USDC on Base). See the PAYMENT-REQUIRED header.",
          free_sample: "/v1/refrigerants/R-410A/sample",
          docs: "/llms.txt",
        },
      }),
    },
    "GET /v1/epa608/questions": {
      accepts: [{ scheme: "exact" as const, price: (context: HTTPRequestContext) => questionsPrice(context.adapter.getUrl()), network, payTo }],
      description:
        `EPA Section 608 practice questions (original content) with choices, correct answer, explanation and citation. Filter by type=core|1|2|3, choose n (1-${MAX_QUESTIONS}, default ${DEFAULT_QUESTIONS}). Price: $0.05 per question returned.`,
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: ["epa-608", "hvac", "certification", "practice-questions", "quiz"],
      extensions: declareDiscoveryExtension({
        input: { type: "core", n: 5 },
        inputSchema: {
          properties: {
            type: { type: "string", enum: ["core", "1", "2", "3", "all"], description: "Exam section" },
            n: { type: "integer", minimum: 1, maximum: MAX_QUESTIONS, default: DEFAULT_QUESTIONS, description: "Number of questions (default 5, maximum 10). Price is $0.05 per question returned." },
            seed: { type: "string", description: "Optional seed for a repeatable random selection" },
            supplemental: { type: "boolean", description: "Include AIM Act supplemental questions (default true)" },
          },
        },
        output: { example: { type: "core", count: 1, questions: [qExample] } },
      }),
      unpaidResponseBody: async (context: HTTPRequestContext) => ({
        contentType: "application/json",
        body: {
          error: "payment_required",
          price: questionsPrice(context.adapter.getUrl()),
          price_per_question: PRICE_PER_QUESTION,
          how: "Pay via x402 (USDC on Base). See the PAYMENT-REQUIRED header.",
          free_sample: "/v1/epa608/sample",
          docs: "/llms.txt",
        },
      }),
    },
  };
  const bankRoutes = Object.fromEntries(banks.map((bank) => {
    const firstType = Object.keys(bank.sections)[0];
    return [`GET /v1/${bank.slug}/questions`, {
      accepts: [{ scheme: "exact" as const, price: (context: HTTPRequestContext) => bankPrice(bank, context.adapter.getUrl()), network, payTo }],
      description:
        `${bank.summary} (original content) with choices, correct answer, explanation and citation. Filter by type=${bankTypes(bank).join("|")}, choose n (1-${MAX_QUESTIONS}, default ${DEFAULT_QUESTIONS}). Price: $0.05 per question returned.`,
      mimeType: "application/json",
      serviceName: SERVICE,
      tags: bank.tags,
      extensions: declareDiscoveryExtension({
        input: { type: firstType, n: 5 },
        inputSchema: {
          properties: {
            type: { type: "string", enum: bankTypes(bank), description: "Exam section" },
            n: { type: "integer", minimum: 1, maximum: MAX_QUESTIONS, default: DEFAULT_QUESTIONS, description: "Number of questions (default 5, maximum 10). Price is $0.05 per question returned." },
            seed: { type: "string", description: "Optional seed for a repeatable random selection" },
          },
        },
        output: { example: { type: firstType, count: 1, questions: [bankSamples(bank)[0]] } },
      }),
      unpaidResponseBody: async (context: HTTPRequestContext) => ({
        contentType: "application/json",
        body: {
          error: "payment_required",
          price: bankPrice(bank, context.adapter.getUrl()),
          price_per_question: PRICE_PER_QUESTION,
          how: "Pay via x402 (USDC on Base). See the PAYMENT-REQUIRED header.",
          free_sample: `/v1/${bank.slug}/sample`,
          docs: "/llms.txt",
        },
      }),
    }];
  }));
  return paymentMiddleware({ ...routes, ...bankRoutes }, server);
}

app.use("*", async (c, next) => {
  // Reject invalid paid-request parameters before asking for or verifying payment.
  if (c.req.method === "GET" || c.req.method === "HEAD") {
    let path = c.req.path;
    try { path = decodeURIComponent(path); } catch {}
    if (path === "/v1/epa608/questions" || path === "/v1/epa608/questions/") {
      const q = parseQuestions(c.req.url);
      if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
    }
    for (const bank of banks) {
      if (path === `/v1/${bank.slug}/questions` || path === `/v1/${bank.slug}/questions/`) {
        const q = parseBank(bank, c.req.url);
        if (q.error !== undefined) return json(c, { error: "bad_request", message: q.error }, 400);
      }
    }
    const match = /^\/v1\/refrigerants\/([^/]+)\/pt\/?$/.exec(path);
    if (match) {
      const r = findRefrigerant(match[1]);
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
  }
  const key = `${c.env.PAY_TO}|${c.env.FACILITATOR_URL}|${c.env.NETWORK}`;
  if (!cached || cached.key !== key) cached = { key, mw: buildMiddleware(c.env) };
  return cached.mw(c, next);
});

function base(c: any) {
  const u = new URL(c.req.url);
  return `${u.protocol}//${u.host}`;
}

app.get("/", (c) =>
  json(c, {
    service: SERVICE,
    description:
      "Pay-per-call data API for AI agents: refrigerant pressure-temperature lookups and EPA 608, EPA 609 (MVAC) and FAA Part 107 (drone pilot) practice questions. Payments via x402 (USDC on Base).",
    payment: { protocol: "x402", version: 2, scheme: "exact", network: c.env.NETWORK || "eip155:8453", asset: "USDC", payTo: c.env.PAY_TO },
    endpoints: {
      free: {
        "GET /": "this index",
        "GET /health": "health check",
        "GET /llms.txt": "human/agent readable docs",
        "GET /openapi.json": "OpenAPI 3.1 description",
        "GET /v1/refrigerants": "list of refrigerants with safety class, GWP, ranges",
        "GET /v1/refrigerants/{id}": "one refrigerant's metadata",
        "GET /v1/refrigerants/{id}/sample": "free sample PT lookup at 40 °F",
        "GET /v1/epa608/sample": "2 free sample questions with answers",
        ...Object.fromEntries(banks.map((bank) => [`GET /v1/${bank.slug}/sample`, `2 free ${bank.name} sample questions with answers and a list of sections`])),
        "GET /v1/sources": "data sources",
      },
      paid: {
        "GET /v1/refrigerants/{id}/pt?temp_f=|psig=": `${PRICE_PT} per call`,
        "GET /v1/epa608/questions?type=core|1|2|3|all&n=": QUESTIONS_PRICE_DESC,
        ...Object.fromEntries(banks.map((bank) => [`GET /v1/${bank.slug}/questions?type=${bankTypes(bank).join("|")}&n=`, QUESTIONS_PRICE_DESC])),
      },
    },
    related: "https://608fieldprep.com",
    related_sites: {
      epa608: "https://608fieldprep.com",
      epa609: "https://608fieldprep.com/609/",
      part107: "https://part107-prep-28h.pages.dev",
    },
  }),
);

app.get("/health", (c) => json(c, { ok: true, refrigerants: refrigerantData.refrigerants.length, questions: questions.length, ...Object.fromEntries(banks.map((bank) => [bank.slug, bank.questions.length])) }));

app.get("/v1/sources", (c) => json(c, { sources: SOURCES }));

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

app.get("/llms.txt", (c) => {
  const b = base(c);
  const txt = `# ${SERVICE}

> Pay-per-call data API for AI agents. Payments use x402 (HTTP 402) with USDC on Base (eip155:8453), "exact" scheme. No accounts or API keys.

## Paid endpoints

- GET ${b}/v1/refrigerants/{id}/pt?temp_f=40 — saturation pressure at a temperature. Price ${PRICE_PT}.
- GET ${b}/v1/refrigerants/{id}/pt?psig=118 — saturation temperature at a gauge pressure. Price ${PRICE_PT}.
  - {id}: R-22, R-12, R-134a, R-32, R-1234yf, R-1234ze(E), R-290, R-600a, R-717, R-744, R-123, R-410A, R-404A, R-507A, R-407C, R-454B (aliases like R410A work).
  - Blends return bubble (liquid) and dew (vapor) values.
  - Pressures in psig (gauge). psia = psig + 14.6959.
- GET ${b}/v1/epa608/questions?type=core|1|2|3|all&n=5&seed=abc&supplemental=true — EPA 608 practice questions with answer, explanation and citation. Price: ${QUESTIONS_PRICE_DESC}. n must be an integer from 1 to 10 (default 5); other values return HTTP 400 without charge.
${banks.map((bank) => "- GET " + b + "/v1/" + bank.slug + "/questions?type=" + bankTypes(bank).join("|") + "&n=5&seed=abc — " + bank.summary + " with answer, explanation and citation. Price: " + QUESTIONS_PRICE_DESC + ". n must be an integer from 1 to 10 (default 5); other values return HTTP 400 without charge.\n  - type: " + Object.entries(bank.sections).map(([key, label]) => key + " (" + label + ")").join(", ") + ", or all (default). If a section has fewer questions than requested, only the available questions are returned and charged.").join("\n")}

## Free endpoints

- GET ${b}/ — index
- GET ${b}/health
- GET ${b}/openapi.json
- GET ${b}/v1/refrigerants — index with safety class, GWP and valid ranges
- GET ${b}/v1/refrigerants/{id} — metadata
- GET ${b}/v1/refrigerants/{id}/sample — free PT sample at 40 °F
- GET ${b}/v1/epa608/sample — 2 free sample questions
${banks.map((bank) => "- GET " + b + "/v1/" + bank.slug + "/sample — 2 free " + bank.name + " sample questions and section counts").join("\n")}
- GET ${b}/v1/sources — data sources

## How to pay

1. Call a paid endpoint. It returns HTTP 402 with a PAYMENT-REQUIRED header (base64 JSON) listing accepted payment requirements.
2. Sign the payment with an x402 client and retry with the PAYMENT-SIGNATURE header.
3. The response includes the data and a PAYMENT-RESPONSE header with the settlement transaction.

Invalid parameters on paid endpoints return HTTP 400 before payment and are not charged.

## Sources

${SOURCES.map((s) => `- ${s.what}: ${s.source}`).join("\n")}

Data is for reference; verify against manufacturer PT charts for critical work.
`;
  return c.text(txt);
});

app.get("/openapi.json", (c) => {
  const b = base(c);
  const pay402 = { description: "Payment Required (x402). See PAYMENT-REQUIRED header.", headers: { "PAYMENT-REQUIRED": { schema: { type: "string" } } } };
  return c.json({
    openapi: "3.1.0",
    info: {
      title: SERVICE,
      version: "1.0.0",
      description: "Pay-per-call refrigerant PT data and EPA 608, EPA 609 (MVAC) and FAA Part 107 (drone pilot) practice questions via x402 (USDC on Base).",
    },
    servers: [{ url: b }],
    paths: {
      "/v1/refrigerants": { get: { summary: "List refrigerants (free)", responses: { "200": { description: "OK" } } } },
      "/v1/refrigerants/{id}": { get: { summary: "Refrigerant metadata (free)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "404": { description: "Unknown refrigerant" } } } },
      "/v1/refrigerants/{id}/sample": { get: { summary: "Free PT sample at 40 °F", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" } } } },
      "/v1/refrigerants/{id}/pt": {
        get: {
          summary: `PT lookup (${PRICE_PT}, x402)`,
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" }, example: "R-410A" },
            { name: "temp_f", in: "query", schema: { type: "number" }, description: "Temperature in °F; provide this or psig" },
            { name: "psig", in: "query", schema: { type: "number" }, description: "Gauge pressure; provide this or temp_f" },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad or out-of-range parameter (not charged)" }, "402": pay402 },
          "x-payment-info": { protocols: ["x402"], price: PRICE_PT, network: "eip155:8453", asset: "USDC" },
        },
      },
      "/v1/epa608/questions": {
        get: {
          summary: "EPA 608 practice questions ($0.05 per question, x402)",
          description: QUESTIONS_PRICE_DESC,
          parameters: [
            { name: "type", in: "query", schema: { type: "string", enum: ["core", "1", "2", "3", "all"] } },
            { name: "n", in: "query", schema: { type: "integer", minimum: 1, maximum: MAX_QUESTIONS, default: DEFAULT_QUESTIONS }, description: "Number of questions to return. Price is $0.05 per question returned." },
            { name: "seed", in: "query", schema: { type: "string" } },
            { name: "supplemental", in: "query", schema: { type: "boolean", default: true } },
          ],
          responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
          "x-payment-info": { protocols: ["x402"], price: PRICE_PER_QUESTION, unit: "per question", quantityParameter: "n", defaultPrice: "$0.25", maxPrice: "$0.50", network: "eip155:8453", asset: "USDC" },
        },
      },
      "/v1/epa608/sample": { get: { summary: "2 free sample questions", responses: { "200": { description: "OK" } } } },
      ...Object.fromEntries(banks.flatMap((bank) => [
        [`/v1/${bank.slug}/questions`, {
          get: {
            summary: `${bank.name} practice questions ($0.05 per question, x402)`,
            description: bank.summary + ". " + QUESTIONS_PRICE_DESC + ". If a section has fewer questions than requested, only the available questions are returned and charged.",
            parameters: [
              { name: "type", in: "query", schema: { type: "string", enum: bankTypes(bank), default: "all" }, description: Object.entries(bank.sections).map(([key, label]) => key + ": " + label).join("; ") },
              { name: "n", in: "query", schema: { type: "integer", minimum: 1, maximum: MAX_QUESTIONS, default: DEFAULT_QUESTIONS }, description: "Number of questions to return. Price is $0.05 per question returned." },
              { name: "seed", in: "query", schema: { type: "string" }, description: "Optional seed for a repeatable random selection" },
            ],
            responses: { "200": { description: "OK" }, "400": { description: "Bad parameter (not charged)" }, "402": pay402 },
            "x-payment-info": { protocols: ["x402"], price: PRICE_PER_QUESTION, unit: "per question", quantityParameter: "n", defaultPrice: "$0.25", maxPrice: "$0.50", network: "eip155:8453", asset: "USDC" },
          },
        }],
        [`/v1/${bank.slug}/sample`, { get: { summary: `2 free ${bank.name} sample questions`, responses: { "200": { description: "OK" } } } }],
      ])),
      "/v1/sources": { get: { summary: "Data sources", responses: { "200": { description: "OK" } } } },
      "/health": { get: { summary: "Health", responses: { "200": { description: "OK" } } } },
    },
  });
});

app.notFound((c) => json(c, { error: "not_found", see: "/llms.txt" }, 404));

export default app;

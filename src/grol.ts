import grolQuestionsJson from "./data/grol-questions.json";
import grolRefJson from "./data/grol-reference.json";

export interface GrolQuestion {
  id: string;
  section: string;
  topic: string;
  question: string;
  choices: string[];
  answerIndex: number;
  explanation: string;
  citation: string;
  element: number;
  topicNum: number;
  official: boolean;
  free?: boolean;
  figure?: string;
  ruleNote?: string;
  explanationKind?: string;
}

export const grolQuestions = grolQuestionsJson.questions as GrolQuestion[];
export const grolReference = grolRefJson;

const SECTIONS = Object.keys(grolRefJson.subelements);
const MAX_QUESTIONS = 10;
const DEFAULT_QUESTIONS = 5;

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

export function parseGrolQuestions(url: string): { error: string } | { error?: undefined; element: string; section: string; pool: GrolQuestion[]; n: number; seed?: string } {
  const params = new URL(url).searchParams;
  const elementRaw = (params.get("element") || "all").trim().toLowerCase();
  const sectionRaw = (params.get("section") || params.get("type") || "all").trim();

  let pool = grolQuestions;
  if (elementRaw !== "all") {
    if (elementRaw !== "1" && elementRaw !== "3") return { error: "element must be 1, 3, or all" };
    pool = pool.filter((q) => q.element === Number(elementRaw));
  }
  if (sectionRaw.toLowerCase() !== "all") {
    if (!SECTIONS.includes(sectionRaw)) return { error: `section must be a valid subelement (${SECTIONS.slice(0, 6).join(", ")}...) or all` };
    pool = pool.filter((q) => q.section === sectionRaw);
  }
  if (pool.length === 0) return { error: "No questions match the selected element and section." };

  const values = params.getAll("n");
  const raw = values.length ? values[0] : undefined;
  let n = DEFAULT_QUESTIONS;
  if (raw !== undefined) {
    if (values.length !== 1 || !/^[0-9]+$/.test(raw)) return { error: `n must be a single integer from 1 to ${MAX_QUESTIONS}` };
    n = Number(raw);
  }
  if (!Number.isInteger(n) || n < 1 || n > MAX_QUESTIONS) return { error: `n must be an integer from 1 to ${MAX_QUESTIONS}` };
  return { element: elementRaw, section: sectionRaw, pool, n: Math.min(n, pool.length), seed: params.get("seed") ?? undefined };
}

export function grolQuestionsPrice(url: string): string {
  const q = parseGrolQuestions(url);
  const count = q.error !== undefined ? DEFAULT_QUESTIONS : q.n;
  return `$${((count * 5) / 100).toFixed(2)}`;
}

export function getGrolQuestionsResponse(q: Exclude<ReturnType<typeof parseGrolQuestions>, { error: string }>) {
  const rnd = q.seed !== undefined ? mulberry32(hashStr(q.seed)) : Math.random;
  const arr = q.pool.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return {
    element: q.element,
    section: q.section,
    count: q.n,
    pool_size: q.pool.length,
    questions: arr.slice(0, q.n).map((item) => ({ ...item, answer: item.choices[item.answerIndex] })),
    source: grolQuestionsJson.source,
    note: grolQuestionsJson.note,
  };
}

export function getGrolQuestionById(url: string): { status: 200 | 400 | 404; body: unknown } {
  const id = new URL(url).searchParams.get("id")?.trim();
  if (!id || !/^[13]-[0-9A-Za-z]+$/.test(id)) {
    return { status: 400, body: { error: "bad_request", message: "id is required (e.g. 1-1A1 or 3-10B4)." } };
  }
  const found = grolQuestions.find((q) => q.id.toUpperCase() === id.toUpperCase());
  if (!found) return { status: 404, body: { error: "not_found", message: `GROL question '${id}' not found.` } };
  return { status: 200, body: { question: { ...found, answer: found.choices[found.answerIndex] }, source: grolQuestionsJson.source, note: grolQuestionsJson.note } };
}

export function runGrolFormula(url: string): { status: 200 | 400; body: unknown } {
  const params = new URL(url).searchParams;
  const id = params.get("id")?.trim().toLowerCase();

  const num = (k: string) => {
    const v = params.get(k);
    if (v === null || v === "") return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  };

  if (id === "xl") {
    const f = num("f_hz");
    const l = num("l_h");
    if (!f || !l || f <= 0 || l <= 0) return { status: 400, body: { error: "bad_request", message: "id=xl requires positive f_hz and l_h." } };
    return { status: 200, body: { id, f_hz: f, l_h: l, xl_ohms: Number((2 * Math.PI * f * l).toFixed(6)), formula: "X_L = 2 * pi * f * L" } };
  }
  if (id === "xc") {
    const f = num("f_hz");
    const c = num("c_f");
    if (!f || !c || f <= 0 || c <= 0) return { status: 400, body: { error: "bad_request", message: "id=xc requires positive f_hz and c_f." } };
    return { status: 200, body: { id, f_hz: f, c_f: c, xc_ohms: Number((1 / (2 * Math.PI * f * c)).toFixed(6)), formula: "X_C = 1 / (2 * pi * f * C)" } };
  }
  if (id === "resonance") {
    const l = num("l_h");
    const c = num("c_f");
    if (!l || !c || l <= 0 || c <= 0) return { status: 400, body: { error: "bad_request", message: "id=resonance requires positive l_h and c_f." } };
    const fHz = 1 / (2 * Math.PI * Math.sqrt(l * c));
    return { status: 200, body: { id, l_h: l, c_f: c, resonant_freq_hz: Number(fHz.toFixed(4)), resonant_freq_mhz: Number((fHz / 1e6).toFixed(6)), formula: "f_r = 1 / (2 * pi * sqrt(L * C))" } };
  }
  if (id === "db-power") {
    const p1 = num("p1");
    const p2 = num("p2");
    if (!p1 || !p2 || p1 <= 0 || p2 <= 0) return { status: 400, body: { error: "bad_request", message: "id=db-power requires positive p1 and p2." } };
    return { status: 200, body: { id, p1, p2, db: Number((10 * Math.log10(p2 / p1)).toFixed(4)), formula: "dB = 10 * log10(P2 / P1)" } };
  }
  if (id === "db-voltage") {
    const v1 = num("v1");
    const v2 = num("v2");
    if (!v1 || !v2 || v1 <= 0 || v2 <= 0) return { status: 400, body: { error: "bad_request", message: "id=db-voltage requires positive v1 and v2." } };
    return { status: 200, body: { id, v1, v2, db: Number((20 * Math.log10(v2 / v1)).toFixed(4)), formula: "dB = 20 * log10(V2 / V1)" } };
  }
  if (id === "swr") {
    const z1 = num("z1");
    const z2 = num("z2");
    if (!z1 || !z2 || z1 <= 0 || z2 <= 0) return { status: 400, body: { error: "bad_request", message: "id=swr requires positive z1 and z2 (ohms)." } };
    const swr = Math.max(z1, z2) / Math.min(z1, z2);
    return { status: 200, body: { id, z1, z2, swr: Number(swr.toFixed(4)), formula: "SWR = max(Z1, Z2) / min(Z1, Z2)" } };
  }
  if (id === "ohm") {
    const e = num("e") ?? num("v");
    const i = num("i");
    const r = num("r");
    const p = num("p");
    const vals: Record<string, number> = {};
    for (const [k, v] of [["e", e], ["i", i], ["r", r], ["p", p]] as const) {
      if (v !== undefined) {
        if (!Number.isFinite(v) || v <= 0) return { status: 400, body: { error: "bad_request", message: `${k} must be positive.` } };
        vals[k] = v;
      }
    }
    if (Object.keys(vals).length !== 2) return { status: 400, body: { error: "bad_request", message: "id=ohm requires exactly two of e (or v), i, r, p." } };
    let { e: E, i: I, r: R, p: P } = vals;
    if (E && I) { R = E / I; P = E * I; }
    else if (E && R) { I = E / R; P = (E * E) / R; }
    else if (E && P) { I = P / E; R = (E * E) / P; }
    else if (I && R) { E = I * R; P = I * I * R; }
    else if (I && P) { E = P / I; R = P / (I * I); }
    else if (R && P) { E = Math.sqrt(P * R); I = Math.sqrt(P / R); }
    return { status: 200, body: { id, voltage_v: Number(E!.toFixed(6)), current_a: Number(I!.toFixed(6)), resistance_ohms: Number(R!.toFixed(6)), power_w: Number(P!.toFixed(6)), formula: "E = I * R; P = E * I" } };
  }

  return { status: 400, body: { error: "bad_request", message: "id must be xl, xc, resonance, db-power, db-voltage, swr, or ohm." } };
}

export function grolSample() {
  return {
    sample: true,
    bank_size: grolQuestions.length,
    element1_count: grolQuestionsJson.element1Count,
    element3_count: grolQuestionsJson.element3Count,
    questions: [grolQuestions[0], grolQuestions.find((q) => q.element === 3) || grolQuestions[1]].map((item) => ({ ...item, answer: item.choices[item.answerIndex] })),
    paid_endpoints: {
      questions: "/v1/grol/questions?element=1|3|all&section=e1-A..e3-Q|all&n=1..10 ($0.05/question)",
      question: "/v1/grol/question?id=3-10B4 ($0.005)",
      structure: "/v1/grol/structure ($0.005)",
      formula: "/v1/grol/formula?id=xl|xc|resonance|db-power|db-voltage|swr|ohm&... ($0.005)",
    },
    source: grolQuestionsJson.source,
  };
}

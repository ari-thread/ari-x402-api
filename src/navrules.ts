import navQuestionsJson from "./data/navrules-questions.json";
import navRefJson from "./data/navrules-reference.json";
import navNotesJson from "./data/navrules-source-notes.json";

export const NAVRULES_NOTE = "Exam study only, never for navigation.";

export interface NavRulesQuestion {
  id: string;
  section: string;
  topic: string;
  waters: string;
  question: string;
  choices: string[];
  answerIndex: number;
  explanation: string;
  citation: string;
  origin: string;
  sourceIds?: string[];
  free?: boolean;
}

export const navRulesQuestions = navQuestionsJson.questions as NavRulesQuestion[];
export const navRulesReference = navRefJson;
export const navRulesNotes = navNotesJson;

const SECTIONS = ["inland", "steering", "lights", "sound", "general"];
const WATERS = ["inland", "international", "both"];
const ORIGINS = ["official", "original"];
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

export function parseNavRulesQuestions(url: string): { error: string } | { error?: undefined; section: string; waters: string; origin: string; pool: NavRulesQuestion[]; n: number; seed?: string } {
  const params = new URL(url).searchParams;
  const section = (params.get("section") || params.get("type") || "all").trim().toLowerCase();
  const waters = (params.get("waters") || "all").trim().toLowerCase();
  const origin = (params.get("origin") || "all").trim().toLowerCase();

  let pool = navRulesQuestions;
  if (section !== "all") {
    if (!SECTIONS.includes(section)) return { error: `section must be ${SECTIONS.join(", ")} or all` };
    pool = pool.filter((q) => q.section === section);
  }
  if (waters !== "all") {
    if (!WATERS.includes(waters)) return { error: `waters must be ${WATERS.join(", ")} or all` };
    pool = pool.filter((q) => q.waters === waters);
  }
  if (origin !== "all") {
    if (!ORIGINS.includes(origin)) return { error: `origin must be ${ORIGINS.join(", ")} or all` };
    pool = pool.filter((q) => q.origin === origin);
  }
  if (pool.length === 0) return { error: "No questions match the selected filters." };

  const values = params.getAll("n");
  const raw = values.length ? values[0] : undefined;
  let n = DEFAULT_QUESTIONS;
  if (raw !== undefined) {
    if (values.length !== 1 || !/^[0-9]+$/.test(raw)) return { error: `n must be a single integer from 1 to ${MAX_QUESTIONS}` };
    n = Number(raw);
  }
  if (!Number.isInteger(n) || n < 1 || n > MAX_QUESTIONS) return { error: `n must be an integer from 1 to ${MAX_QUESTIONS}` };
  return { section, waters, origin, pool, n: Math.min(n, pool.length), seed: params.get("seed") ?? undefined };
}

export function navRulesQuestionsPrice(url: string): string {
  const q = parseNavRulesQuestions(url);
  const count = q.error !== undefined ? DEFAULT_QUESTIONS : q.n;
  return `$${((count * 5) / 100).toFixed(2)}`;
}

export function getNavRulesQuestionsResponse(q: Exclude<ReturnType<typeof parseNavRulesQuestions>, { error: string }>) {
  const rnd = q.seed !== undefined ? mulberry32(hashStr(q.seed)) : Math.random;
  const arr = q.pool.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return {
    section: q.section,
    waters: q.waters,
    origin: q.origin,
    count: q.n,
    pool_size: q.pool.length,
    questions: arr.slice(0, q.n).map((item) => ({ ...item, answer: item.choices[item.answerIndex] })),
    note: NAVRULES_NOTE,
    sources: navNotesJson.sources,
  };
}

export function getNavRulesReference(url: string) {
  const topic = new URL(url).searchParams.get("topic")?.trim().toLowerCase();
  const tables = topic
    ? navRefJson.tables.filter((t: any) => t.title.toLowerCase().includes(topic))
    : navRefJson.tables;
  return {
    topic: topic ?? null,
    count: tables.length,
    tables,
    note: NAVRULES_NOTE,
    sources: navNotesJson.sources,
  };
}

export function navRulesSample() {
  return {
    sample: true,
    bank_size: navRulesQuestions.length,
    sections: Object.fromEntries(SECTIONS.map((s) => [s, navRulesQuestions.filter((q) => q.section === s).length])),
    waters: Object.fromEntries(WATERS.map((w) => [w, navRulesQuestions.filter((q) => q.waters === w).length])),
    questions: [navRulesQuestions[0], navRulesQuestions.find((q) => q.section === "steering") || navRulesQuestions[1]].map((item) => ({ ...item, answer: item.choices[item.answerIndex] })),
    paid_endpoints: {
      questions: "/v1/navrules/questions?section=inland|steering|lights|sound|general|all&waters=inland|international|both|all&origin=official|original|all&n=1..10 ($0.05/question)",
      reference: "/v1/navrules/reference?topic= ($0.005)",
    },
    note: NAVRULES_NOTE,
  };
}

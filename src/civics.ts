import civicsQuestionsJson from "./data/civics128-questions.json";
import civicsRulesJson from "./data/civics128-rules.json";

export interface CivicsQuestion {
  id: string;
  number: number;
  section: string;
  subsection: string;
  question: string;
  acceptedAnswers: string[];
  answersRequired: number;
  special6520: boolean;
  official: boolean;
  variesByLocation?: boolean;
  variesWithOfficials?: boolean;
}

export const civicsQuestions = civicsQuestionsJson.questions as CivicsQuestion[];
export const civicsRules = civicsRulesJson;

const SECTION_MAP: Record<string, string> = {
  government: "American Government",
  history: "American History",
  symbols: "Symbols and Holidays",
};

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

export function parseCivicsQuestions(url: string): { error: string } | { error?: undefined; section: string; star: boolean | null; pool: CivicsQuestion[]; n: number; seed?: string } {
  const params = new URL(url).searchParams;
  const sectionRaw = (params.get("section") || "all").trim().toLowerCase();
  let pool = civicsQuestions;
  if (sectionRaw !== "all") {
    const mapped = Object.hasOwn(SECTION_MAP, sectionRaw) ? SECTION_MAP[sectionRaw] : undefined;
    if (!mapped) return { error: "section must be government, history, symbols, or all" };
    pool = pool.filter((q) => q.section === mapped);
  }
  const starRaw = params.get("star")?.trim().toLowerCase();
  let star: boolean | null = null;
  if (starRaw !== undefined && starRaw !== "") {
    if (starRaw !== "true" && starRaw !== "false") return { error: "star must be true or false" };
    star = starRaw === "true";
    pool = pool.filter((q) => q.special6520 === star);
  }
  const values = params.getAll("n");
  const raw = values.length ? values[0] : undefined;
  let n = DEFAULT_QUESTIONS;
  if (raw !== undefined) {
    if (values.length !== 1 || !/^[0-9]+$/.test(raw)) return { error: `n must be a single integer from 1 to ${MAX_QUESTIONS}` };
    n = Number(raw);
  }
  if (!Number.isInteger(n) || n < 1 || n > MAX_QUESTIONS) return { error: `n must be an integer from 1 to ${MAX_QUESTIONS}` };
  return { section: sectionRaw, star, pool, n: Math.min(n, pool.length), seed: params.get("seed") ?? undefined };
}

export function civicsQuestionsPrice(url: string): string {
  const q = parseCivicsQuestions(url);
  const count = q.error !== undefined ? DEFAULT_QUESTIONS : q.n;
  return `$${((count * 5) / 100).toFixed(2)}`;
}

export function getCivicsQuestionsResponse(q: Exclude<ReturnType<typeof parseCivicsQuestions>, { error: string }>) {
  const rnd = q.seed !== undefined ? mulberry32(hashStr(q.seed)) : Math.random;
  const arr = q.pool.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return {
    section: q.section,
    star_65_20: q.star,
    count: q.n,
    pool_size: q.pool.length,
    format: "spoken_open_ended",
    questions: arr.slice(0, q.n),
    source: civicsQuestionsJson.source,
    note: civicsQuestionsJson.note,
  };
}

export function parseCivicsNumber(url: string): { error: string } | { error?: undefined; question: CivicsQuestion } {
  const raw = new URL(url).searchParams.get("number")?.trim();
  if (!raw || !/^[0-9]+$/.test(raw)) return { error: "number must be an integer from 1 to 128" };
  const num = Number(raw);
  const found = civicsQuestions.find((q) => q.number === num);
  if (!found) return { error: "number must be an integer from 1 to 128" };
  return { question: found };
}

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseCivicsAnswerCheck(url: string): { error: string } | { error?: undefined; question: CivicsQuestion; answer: string } {
  const numRes = parseCivicsNumber(url);
  if (numRes.error !== undefined) return numRes;
  const answer = new URL(url).searchParams.get("answer")?.trim();
  if (!answer || answer.length > 300) return { error: "answer is required (1 to 300 characters)" };
  return { question: numRes.question, answer };
}

export function runCivicsAnswerCheck(question: CivicsQuestion, answer: string) {
  const norm = normalizeText(answer);
  const normalizedListed = question.acceptedAnswers.map((a) => ({
    raw: a,
    norm: normalizeText(a),
    normFull: a.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim(),
  }));
  const matched = normalizedListed.find((x) => x.norm === norm || x.normFull === norm);
  return {
    number: question.number,
    id: question.id,
    question: question.question,
    submittedAnswer: answer,
    listedMatch: Boolean(matched),
    matchedOfficialEntry: matched?.raw ?? null,
    acceptedAnswers: question.acceptedAnswers,
    answersRequired: question.answersRequired,
    note: "This compares text against the verbatim official USCIS accepted-answer list after case and punctuation normalization. It is not grading: USCIS also accepts \"an alternative phrasing of the correct answer\" and the USCIS officer decides during the spoken interview.",
    source: civicsQuestionsJson.source,
  };
}

const VALID_TOPICS = ["filing-date", "scoring", "65-20", "english-exceptions", "changing-answers"] as const;
type RulesTopic = (typeof VALID_TOPICS)[number];

export function runCivicsRules(url: string): { status: 200 | 400; body: unknown } {
  const params = new URL(url).searchParams;
  const topicRaw = (params.get("topic") || "filing-date").trim().toLowerCase();
  const filingDate = params.get("filing_date")?.trim();

  if (!VALID_TOPICS.includes(topicRaw as RulesTopic)) {
    return {
      status: 400,
      body: {
        error: "bad_request",
        message: `topic must be one of: ${VALID_TOPICS.join(", ")}`,
        disclaimer: civicsRules.disclaimer,
      },
    };
  }

  const topic = topicRaw as RulesTopic;
  if (topic === "filing-date") {
    if (filingDate !== undefined && filingDate !== "") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(filingDate) || Number.isNaN(Date.parse(`${filingDate}T00:00:00Z`))) {
        return {
          status: 400,
          body: {
            error: "bad_request",
            message: "filing_date must be a valid YYYY-MM-DD date.",
            ruleText: civicsRules.filingDateRule,
            disclaimer: civicsRules.disclaimer,
          },
        };
      }
      const matchedRule = filingDate < civicsRules.filingDateRule.cutoff
        ? civicsRules.filingDateRule.rules[0]
        : civicsRules.filingDateRule.rules[1];
      return {
        status: 200,
        body: {
          topic,
          filing_date: filingDate,
          matchingRuleRange: matchedRule,
          allFilingDateRules: civicsRules.filingDateRule,
          disclaimer: civicsRules.disclaimer,
        },
      };
    }
    return { status: 200, body: { topic, ruleText: civicsRules.filingDateRule, disclaimer: civicsRules.disclaimer } };
  }

  if (topic === "scoring") {
    return {
      status: 200,
      body: {
        topic,
        tests: { "2025": civicsRules.tests["2025"], "2008": civicsRules.tests["2008"] },
        reexamination: civicsRules.tests.reexamination,
        disclaimer: civicsRules.disclaimer,
      },
    };
  }
  if (topic === "65-20") {
    return { status: 200, body: { topic, ruleText: civicsRules.tests.special6520, disclaimer: civicsRules.disclaimer } };
  }
  if (topic === "english-exceptions") {
    return { status: 200, body: { topic, ruleText: civicsRules.tests.englishExceptions, source: civicsRules.sources.policy, disclaimer: civicsRules.disclaimer } };
  }
  return { status: 200, body: { topic, ruleText: civicsRules.changingAnswers, disclaimer: civicsRules.disclaimer } };
}

export function civicsSample() {
  return {
    sample: true,
    bank_size: civicsQuestions.length,
    special_65_20_count: civicsQuestions.filter((q) => q.special6520).length,
    sections: {
      government: civicsQuestions.filter((q) => q.section === "American Government").length,
      history: civicsQuestions.filter((q) => q.section === "American History").length,
      symbols: civicsQuestions.filter((q) => q.section === "Symbols and Holidays").length,
    },
    format: "spoken_open_ended",
    questions: [civicsQuestions[0], civicsQuestions[1]],
    paid_endpoints: {
      questions: "/v1/civics128/questions?section=government|history|symbols|all&star=true|false&n=1..10 ($0.05/question)",
      question: "/v1/civics128/question?number=1..128 ($0.005)",
      answer_check: "/v1/civics128/answer-check?number=1&answer=Republic ($0.005)",
      rules: "/v1/civics128/rules?topic=filing-date|scoring|65-20|english-exceptions|changing-answers ($0.005)",
    },
    source: civicsQuestionsJson.source,
    note: civicsQuestionsJson.note,
  };
}

import radioQuestionsJson from "./data/radiotech-questions.json";
import bandPrivilegesJson from "./data/radiotech-band-privileges.json";
import calculatorsJson from "./data/radiotech-calculators.json";

export interface RadioTechQuestion {
  id: string;
  section: string;
  topic: string;
  question: string;
  choices: string[];
  answerIndex: number;
  explanation: string;
  citation: string;
  group: string;
  official: boolean;
  figure?: string;
}

export const radioTechQuestions = radioQuestionsJson.questions as RadioTechQuestion[];
export const radioTechBands = bandPrivilegesJson;
export const radioTechCalcs = calculatorsJson;

const SUBELEMENTS = [...new Set(radioTechQuestions.map((q) => q.section))];
const GROUPS = [...new Set(radioTechQuestions.map((q) => q.group))];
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

export function parseRadioTechQuestions(url: string): { error: string } | { error?: undefined; filter: string; pool: RadioTechQuestion[]; n: number; seed?: string } {
  const params = new URL(url).searchParams;
  const groupRaw = params.get("group")?.trim().toUpperCase();
  const subRaw = (params.get("subelement") || params.get("type") || "all").trim().toUpperCase();
  let pool = radioTechQuestions;
  let filter = "all";

  if (groupRaw && groupRaw !== "ALL") {
    if (!GROUPS.includes(groupRaw)) return { error: `group must be a valid NCVEC group (e.g. T1A..T0C) or all` };
    pool = pool.filter((q) => q.group === groupRaw);
    filter = groupRaw;
  } else if (subRaw !== "ALL") {
    if (!SUBELEMENTS.includes(subRaw)) return { error: `subelement must be one of ${SUBELEMENTS.join(", ")} or all` };
    pool = pool.filter((q) => q.section === subRaw);
    filter = subRaw;
  }

  const values = params.getAll("n");
  const raw = values.length ? values[0] : undefined;
  let n = DEFAULT_QUESTIONS;
  if (raw !== undefined) {
    if (values.length !== 1 || !/^[0-9]+$/.test(raw)) return { error: `n must be a single integer from 1 to ${MAX_QUESTIONS}` };
    n = Number(raw);
  }
  if (!Number.isInteger(n) || n < 1 || n > MAX_QUESTIONS) return { error: `n must be an integer from 1 to ${MAX_QUESTIONS}` };
  return { filter, pool, n: Math.min(n, pool.length), seed: params.get("seed") ?? undefined };
}

export function radioTechQuestionsPrice(url: string): string {
  const q = parseRadioTechQuestions(url);
  const count = q.error !== undefined ? DEFAULT_QUESTIONS : q.n;
  return `$${((count * 5) / 100).toFixed(2)}`;
}

export function getRadioTechQuestionsResponse(q: Exclude<ReturnType<typeof parseRadioTechQuestions>, { error: string }>) {
  const rnd = q.seed !== undefined ? mulberry32(hashStr(q.seed)) : Math.random;
  const arr = q.pool.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return {
    filter: q.filter,
    count: q.n,
    pool_size: q.pool.length,
    questions: arr.slice(0, q.n).map((item) => ({ ...item, answer: item.choices[item.answerIndex] })),
    source: radioQuestionsJson.source,
    note: "Official NCVEC 2026-2030 Technician Class (Element 2) question pool, released into the public domain.",
  };
}

export function runBandPrivileges(url: string): { status: 200 | 400; body: unknown } {
  const raw = new URL(url).searchParams.get("freq_mhz")?.trim();
  if (raw === undefined || raw === "") {
    return { status: 200, body: { ...bandPrivilegesJson, query_freq_mhz: null } };
  }
  const freq = Number(raw);
  if (!Number.isFinite(freq) || freq <= 0 || freq > 1_000_000) {
    return { status: 400, body: { error: "bad_request", message: "freq_mhz must be a positive number in MHz (e.g. 146.52)." } };
  }
  const matches = bandPrivilegesJson.technician.filter((b: any) => freq >= b.from_mhz && freq <= b.to_mhz);
  return {
    status: 200,
    body: {
      query_freq_mhz: freq,
      technician_authorized: matches.length > 0,
      matching_segments: matches,
      source: bandPrivilegesJson.source,
      note: bandPrivilegesJson.note,
    },
  };
}

export function runRfCalc(url: string): { status: 200 | 400; body: unknown } {
  const params = new URL(url).searchParams;
  const op = params.get("op")?.trim().toLowerCase();
  const c = calculatorsJson.constants.speed_of_light_m_s;
  const mPerFt = calculatorsJson.constants.meters_per_foot;

  if (op === "wavelength") {
    const fMhz = Number(params.get("freq_mhz"));
    const wlM = Number(params.get("wavelength_m"));
    const hasF = params.has("freq_mhz") && params.get("freq_mhz") !== "";
    const hasW = params.has("wavelength_m") && params.get("wavelength_m") !== "";
    if (hasF === hasW) return { status: 400, body: { error: "bad_request", message: "op=wavelength requires exactly one of freq_mhz or wavelength_m." } };
    if (hasF) {
      if (!Number.isFinite(fMhz) || fMhz <= 0) return { status: 400, body: { error: "bad_request", message: "freq_mhz must be > 0." } };
      const wavelength_m = c / (fMhz * 1e6);
      return { status: 200, body: { op, freq_mhz: fMhz, wavelength_m: Number(wavelength_m.toFixed(6)), wavelength_ft: Number((wavelength_m / mPerFt).toFixed(4)), formula: calculatorsJson.operations.wavelength } };
    }
    if (!Number.isFinite(wlM) || wlM <= 0) return { status: 400, body: { error: "bad_request", message: "wavelength_m must be > 0." } };
    const freq_mhz = c / wlM / 1e6;
    return { status: 200, body: { op, wavelength_m: wlM, freq_mhz: Number(freq_mhz.toFixed(6)), formula: calculatorsJson.operations.wavelength } };
  }

  if (op === "dipole") {
    const fMhz = Number(params.get("freq_mhz"));
    if (!params.get("freq_mhz") || !Number.isFinite(fMhz) || fMhz <= 0) return { status: 400, body: { error: "bad_request", message: "op=dipole requires freq_mhz > 0." } };
    const freeSpaceFt = c / (fMhz * 1e6) / 2 / mPerFt;
    const practicalFt = 468 / fMhz;
    return {
      status: 200,
      body: {
        op,
        freq_mhz: fMhz,
        free_space_half_wavelength_ft: Number(freeSpaceFt.toFixed(4)),
        practical_estimate_ft: Number(practicalFt.toFixed(4)),
        each_leg_practical_ft: Number((practicalFt / 2).toFixed(4)),
        formula: calculatorsJson.operations.dipole,
      },
    };
  }

  if (op === "ohms") {
    const eRaw = params.get("v") ?? params.get("e");
    const iRaw = params.get("i");
    const rRaw = params.get("r");
    const pRaw = params.get("p");
    const vals: Record<string, number> = {};
    for (const [k, raw] of [["e", eRaw], ["i", iRaw], ["r", rRaw], ["p", pRaw]] as const) {
      if (raw !== null && raw !== "") {
        const num = Number(raw);
        if (!Number.isFinite(num) || num <= 0) return { status: 400, body: { error: "bad_request", message: `${k} must be a positive number.` } };
        vals[k] = num;
      }
    }
    if (Object.keys(vals).length !== 2) return { status: 400, body: { error: "bad_request", message: "op=ohms requires exactly two of e (or v), i, r, p." } };
    let { e, i, r, p } = vals;
    if (e !== undefined && i !== undefined) { r = e / i; p = e * i; }
    else if (e !== undefined && r !== undefined) { i = e / r; p = (e * e) / r; }
    else if (e !== undefined && p !== undefined) { i = p / e; r = (e * e) / p; }
    else if (i !== undefined && r !== undefined) { e = i * r; p = i * i * r; }
    else if (i !== undefined && p !== undefined) { e = p / i; r = p / (i * i); }
    else if (r !== undefined && p !== undefined) { e = Math.sqrt(p * r); i = Math.sqrt(p / r); }
    return {
      status: 200,
      body: {
        op,
        voltage_v: Number(e!.toFixed(6)),
        current_a: Number(i!.toFixed(6)),
        resistance_ohms: Number(r!.toFixed(6)),
        power_w: Number(p!.toFixed(6)),
        formula: calculatorsJson.operations.ohms,
      },
    };
  }

  if (op === "db") {
    const ratioRaw = params.get("power_ratio");
    const dbRaw = params.get("db");
    const hasRatio = ratioRaw !== null && ratioRaw !== "";
    const hasDb = dbRaw !== null && dbRaw !== "";
    if (hasRatio === hasDb) return { status: 400, body: { error: "bad_request", message: "op=db requires exactly one of power_ratio or db." } };
    if (hasRatio) {
      const ratio = Number(ratioRaw);
      if (!Number.isFinite(ratio) || ratio <= 0) return { status: 400, body: { error: "bad_request", message: "power_ratio must be > 0." } };
      return { status: 200, body: { op, power_ratio: ratio, db: Number((10 * Math.log10(ratio)).toFixed(4)), formula: calculatorsJson.operations.db } };
    }
    const db = Number(dbRaw);
    if (!Number.isFinite(db)) return { status: 400, body: { error: "bad_request", message: "db must be a finite number." } };
    return { status: 200, body: { op, db, power_ratio: Number((10 ** (db / 10)).toFixed(6)), formula: calculatorsJson.operations.db } };
  }

  return { status: 400, body: { error: "bad_request", message: "op must be wavelength, dipole, ohms, or db." } };
}

export function radioTechSample() {
  return {
    sample: true,
    bank_size: radioTechQuestions.length,
    subelements: Object.fromEntries(SUBELEMENTS.map((s) => [s, radioTechQuestions.filter((q) => q.section === s).length])),
    questions: [radioTechQuestions[0], radioTechQuestions.find((q) => q.section === "T5") || radioTechQuestions[1]].map((item) => ({ ...item, answer: item.choices[item.answerIndex] })),
    paid_endpoints: {
      questions: "/v1/radiotech/questions?subelement=T1..T0|group=T1A..T0C|all&n=1..10 ($0.05/question)",
      band_privileges: "/v1/radiotech/band-privileges?freq_mhz=146.52 ($0.005)",
      rf_calc: "/v1/radiotech/rf-calc?op=wavelength|dipole|ohms|db&... ($0.005)",
    },
    source: radioQuestionsJson.source,
  };
}

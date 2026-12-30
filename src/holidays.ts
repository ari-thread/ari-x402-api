import opmData from "./data/opm-holidays.json";

export const HOLIDAY_CALENDAR = "US federal holidays (OPM rules, weekends excluded; includes weekend-observed dates). Federal holidays differ from some state and Federal Reserve bank holidays.";
export const MIN_YEAR = opmData.min_year;
export const MAX_YEAR = opmData.max_year;
export const YEARS_COVERED = `${MIN_YEAR}-${MAX_YEAR}`;

interface HolidayEntry { date: string; name: string; }
const HOLIDAYS: HolidayEntry[] = opmData.holidays;
const HOLIDAY_MAP = new Map<string, string[]>();
for (const h of HOLIDAYS) {
  const arr = HOLIDAY_MAP.get(h.date) || [];
  arr.push(h.name);
  HOLIDAY_MAP.set(h.date, arr);
}

function isValidYmd(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function inCoveredYears(ymd: string): boolean {
  const y = Number(ymd.slice(0, 4));
  return y >= MIN_YEAR && y <= MAX_YEAR;
}

function parseUtcDate(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fmtUtcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function isWeekend(d: Date): boolean {
  const dow = d.getUTCDay();
  return dow === 0 || dow === 6;
}

function isBusinessDayDate(d: Date): boolean {
  if (isWeekend(d)) return false;
  return !HOLIDAY_MAP.has(fmtUtcDate(d));
}

export type BusinessDaysQuery =
  | { error: string }
  | { error?: undefined; op: "count"; from: string; to: string }
  | { error?: undefined; op: "add"; date: string; n: number }
  | { error?: undefined; op: "check"; date: string }
  | { error?: undefined; op: "holidays"; year: number };

export function parseBusinessDaysParams(url: string): BusinessDaysQuery {
  const params = new URL(url).searchParams;
  let op = params.get("op")?.trim().toLowerCase();
  const from = params.get("from")?.trim();
  const to = params.get("to")?.trim();
  const date = params.get("date")?.trim();
  const nRaw = params.get("n")?.trim();
  const yearRaw = params.get("year")?.trim();

  if (!op) {
    if (from || to) op = "count";
    else if (date && nRaw !== undefined && nRaw !== "") op = "add";
    else if (date) op = "check";
    else if (yearRaw) op = "holidays";
    else return { error: "Provide op=count (from,to), op=add (date,n), op=check (date), or op=holidays (year)." };
  }

  if (op === "count") {
    if (!from || !to) return { error: "op=count requires both from and to (YYYY-MM-DD)." };
    if (!isValidYmd(from) || !isValidYmd(to)) return { error: "from and to must be valid YYYY-MM-DD dates." };
    if (!inCoveredYears(from) || !inCoveredYears(to)) return { error: `Dates must be within covered OPM years (${YEARS_COVERED}).` };
    if (from > to) return { error: "from must be on or before to." };
    return { op: "count", from, to };
  }

  if (op === "add") {
    if (!date || !isValidYmd(date)) return { error: "op=add requires a valid date (YYYY-MM-DD)." };
    if (!inCoveredYears(date)) return { error: `date must be within covered OPM years (${YEARS_COVERED}).` };
    if (!nRaw || !/^-?[0-9]+$/.test(nRaw)) return { error: "op=add requires integer n (-365 to 365)." };
    const n = Number(nRaw);
    if (n < -365 || n > 365) return { error: "n must be between -365 and 365." };
    return { op: "add", date, n };
  }

  if (op === "check") {
    if (!date || !isValidYmd(date)) return { error: "op=check requires a valid date (YYYY-MM-DD)." };
    if (!inCoveredYears(date)) return { error: `date must be within covered OPM years (${YEARS_COVERED}).` };
    return { op: "check", date };
  }

  if (op === "holidays") {
    if (!yearRaw || !/^[0-9]{4}$/.test(yearRaw)) return { error: `op=holidays requires year (${YEARS_COVERED}).` };
    const year = Number(yearRaw);
    if (year < MIN_YEAR || year > MAX_YEAR) return { error: `year must be between ${MIN_YEAR} and ${MAX_YEAR}.` };
    return { op: "holidays", year };
  }

  return { error: "op must be count, add, check, or holidays." };
}

export function runBusinessDays(q: Exclude<BusinessDaysQuery, { error: string }>) {
  if (q.op === "holidays") {
    const list = HOLIDAYS.filter((h) => h.date.startsWith(`${q.year}-`));
    return {
      status: 200 as const,
      body: {
        op: "holidays",
        year: q.year,
        years_covered: YEARS_COVERED,
        count: list.length,
        holidays: list,
        calendar: HOLIDAY_CALENDAR,
        source: opmData.source,
      },
    };
  }

  if (q.op === "check") {
    const d = parseUtcDate(q.date);
    const holidayNames = HOLIDAY_MAP.get(q.date) || [];
    const weekend = isWeekend(d);
    const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    return {
      status: 200 as const,
      body: {
        op: "check",
        date: q.date,
        day_of_week: days[d.getUTCDay()],
        is_business_day: !weekend && holidayNames.length === 0,
        is_weekend: weekend,
        is_federal_holiday: holidayNames.length > 0,
        holiday_name: holidayNames[0] ?? null,
        years_covered: YEARS_COVERED,
        calendar: HOLIDAY_CALENDAR,
        source: opmData.source,
      },
    };
  }

  if (q.op === "count") {
    const cur = parseUtcDate(q.from);
    const end = parseUtcDate(q.to);
    let businessDays = 0;
    let calendarDays = 0;
    const holidaysInRange: HolidayEntry[] = [];
    while (cur <= end) {
      calendarDays++;
      const ymd = fmtUtcDate(cur);
      const hNames = HOLIDAY_MAP.get(ymd);
      if (hNames) {
        for (const name of hNames) holidaysInRange.push({ date: ymd, name });
      }
      if (isBusinessDayDate(cur)) businessDays++;
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return {
      status: 200 as const,
      body: {
        op: "count",
        from: q.from,
        to: q.to,
        inclusive: true,
        calendar_days: calendarDays,
        business_days: businessDays,
        holidays_in_range: holidaysInRange,
        years_covered: YEARS_COVERED,
        calendar: HOLIDAY_CALENDAR,
        source: opmData.source,
      },
    };
  }

  // op === "add"
  const cur = parseUtcDate(q.date);
  const step = q.n >= 0 ? 1 : -1;
  let remaining = Math.abs(q.n);
  const holidaysSkipped: HolidayEntry[] = [];
  while (remaining > 0) {
    cur.setUTCDate(cur.getUTCDate() + step);
    const ymd = fmtUtcDate(cur);
    if (!inCoveredYears(ymd)) {
      return { status: 400 as const, body: { error: "out_of_range", message: `Resulting date ${ymd} falls outside covered OPM years (${YEARS_COVERED}).` } };
    }
    const hNames = HOLIDAY_MAP.get(ymd);
    if (hNames) {
      for (const name of hNames) holidaysSkipped.push({ date: ymd, name });
    }
    if (isBusinessDayDate(cur)) remaining--;
  }
  return {
    status: 200 as const,
    body: {
      op: "add",
      start_date: q.date,
      business_days_added: q.n,
      result_date: fmtUtcDate(cur),
      holidays_skipped: holidaysSkipped,
      years_covered: YEARS_COVERED,
      calendar: HOLIDAY_CALENDAR,
      source: opmData.source,
    },
  };
}

export function businessDaysSample() {
  const sampleRes = runBusinessDays({ op: "count", from: "2026-12-24", to: "2027-01-04" });
  return {
    sample: true,
    ...sampleRes.body,
    paid_endpoint: "/v1/us/business-days?op=count&from=2026-12-24&to=2027-01-04 (also op=add|check|holidays)",
    price: "$0.002",
  };
}

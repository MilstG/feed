import { DateTime } from "luxon";

export const ZONE = "America/New_York";

export interface MetricDef {
  unit: string;
  label: string;
}

export interface ReleaseDef {
  name: string;
  agency: string;
  time: string;
  metrics: Record<string, MetricDef>;
}

export const RELEASES: Record<string, ReleaseDef> = {
  cpi: {
    name: "CPI",
    agency: "BLS",
    time: "08:30",
    metrics: {
      headline_mm: { unit: "pct", label: "CPI headline m/m, seasonally adjusted" },
      headline_yy: { unit: "pct", label: "CPI headline y/y, not seasonally adjusted" },
      core_mm: { unit: "pct", label: "Core CPI m/m, seasonally adjusted" },
      core_yy: { unit: "pct", label: "Core CPI y/y, not seasonally adjusted" },
    },
  },
  pce: {
    name: "Personal Income and Outlays",
    agency: "BEA",
    time: "08:30",
    metrics: {
      headline_mm: { unit: "pct", label: "PCE price index m/m" },
      headline_yy: { unit: "pct", label: "PCE price index y/y" },
      core_mm: { unit: "pct", label: "Core PCE price index m/m" },
      core_yy: { unit: "pct", label: "Core PCE price index y/y" },
      spending_mm: { unit: "pct", label: "Personal consumption expenditures m/m, current dollars" },
    },
  },
  jobs: {
    name: "Employment Situation",
    agency: "BLS",
    time: "08:30",
    metrics: {
      nfp: { unit: "thousands", label: "Nonfarm payrolls, monthly change" },
      unemployment: { unit: "pct", label: "Unemployment rate" },
      ahe_mm: { unit: "pct", label: "Average hourly earnings m/m" },
      ahe_yy: { unit: "pct", label: "Average hourly earnings y/y" },
    },
  },
  gdp: {
    name: "Gross Domestic Product",
    agency: "BEA",
    time: "08:30",
    metrics: {
      real_qq_saar: { unit: "pct", label: "Real GDP q/q, seasonally adjusted annual rate" },
      core_pce_qq: { unit: "pct", label: "Core PCE prices q/q, seasonally adjusted annual rate" },
    },
  },
  ppi: {
    name: "PPI",
    agency: "BLS",
    time: "08:30",
    metrics: {
      final_demand_mm: { unit: "pct", label: "PPI final demand m/m, seasonally adjusted" },
      final_demand_yy: { unit: "pct", label: "PPI final demand y/y, not seasonally adjusted" },
      core_mm: { unit: "pct", label: "PPI final demand less foods and energy m/m, seasonally adjusted" },
      core_yy: { unit: "pct", label: "PPI final demand less foods and energy y/y, not seasonally adjusted" },
    },
  },
  claims: {
    name: "Unemployment Insurance Weekly Claims",
    agency: "DOL",
    time: "08:30",
    metrics: {
      initial: { unit: "persons", label: "Initial claims, seasonally adjusted" },
      continuing: { unit: "persons", label: "Insured unemployment (continuing claims), seasonally adjusted" },
    },
  },
  retail: {
    name: "Advance Retail Sales",
    agency: "Census",
    time: "08:30",
    metrics: {
      headline_mm: { unit: "pct", label: "Retail and food services sales m/m" },
      ex_autos_mm: { unit: "pct", label: "Retail and food services sales excluding motor vehicles m/m" },
      control_mm: {
        unit: "pct",
        label:
          "Control group m/m: retail and food services excluding motor vehicles, building materials, gasoline, and food services",
      },
    },
  },
  eci: {
    name: "Employment Cost Index",
    agency: "BLS",
    time: "08:30",
    metrics: {
      total_comp_qq: { unit: "pct", label: "ECI civilian total compensation q/q, seasonally adjusted" },
      wages_qq: { unit: "pct", label: "ECI civilian wages and salaries q/q, seasonally adjusted" },
      total_comp_yy: { unit: "pct", label: "ECI civilian total compensation y/y, not seasonally adjusted" },
    },
  },
  jolts: {
    name: "JOLTS",
    agency: "BLS",
    time: "10:00",
    metrics: {
      openings: { unit: "thousands", label: "Job openings, level" },
      hires: { unit: "thousands", label: "Hires, level" },
      quits: { unit: "thousands", label: "Quits, level" },
    },
  },
  ism_manufacturing: {
    name: "ISM Manufacturing PMI",
    agency: "ISM",
    time: "10:00",
    metrics: {
      headline: { unit: "index", label: "Manufacturing PMI" },
      prices: { unit: "index", label: "Manufacturing prices" },
      new_orders: { unit: "index", label: "Manufacturing new orders" },
      employment: { unit: "index", label: "Manufacturing employment" },
    },
  },
  ism_services: {
    name: "ISM Services PMI",
    agency: "ISM",
    time: "10:00",
    metrics: {
      headline: { unit: "index", label: "Services PMI" },
      prices: { unit: "index", label: "Services prices" },
      new_orders: { unit: "index", label: "Services new orders" },
      employment: { unit: "index", label: "Services employment" },
    },
  },
  umich: {
    name: "University of Michigan Consumer Sentiment",
    agency: "UMich",
    time: "10:00",
    metrics: {
      sentiment: { unit: "index", label: "Consumer Sentiment Index" },
      inflation_1y: { unit: "pct", label: "1-Year Inflation Expectations" },
    },
  },
  durable_goods: {
    name: "Durable Goods Orders",
    agency: "Census",
    time: "08:30",
    metrics: {
      headline_mm: { unit: "pct", label: "Durable goods new orders m/m" },
      core_capital_mm: { unit: "pct", label: "Core capital goods orders (nondefense ex-aircraft) m/m" },
    },
  },
  housing_starts: {
    name: "Housing Starts & Building Permits",
    agency: "Census",
    time: "08:30",
    metrics: {
      starts: { unit: "thousands", label: "Housing starts, SAAR (thousands)" },
      permits: { unit: "thousands", label: "Building permits, SAAR (thousands)" },
      starts_mm: { unit: "pct", label: "Housing starts m/m" },
      permits_mm: { unit: "pct", label: "Building permits m/m" },
    },
  },
  industrial_production: {
    name: "Industrial Production & Capacity Utilization",
    agency: "Federal Reserve",
    time: "09:15",
    metrics: {
      ip_mm: { unit: "pct", label: "Industrial production m/m" },
      manufacturing_mm: { unit: "pct", label: "Manufacturing output m/m" },
      capacity_util: { unit: "pct", label: "Capacity utilization rate" },
    },
  },
  empire_state: {
    name: "NY Fed Empire State Manufacturing",
    agency: "NY Fed",
    time: "08:30",
    metrics: {
      headline: { unit: "index", label: "General business conditions index" },
    },
  },
  philly_fed: {
    name: "Philly Fed Manufacturing",
    agency: "Philly Fed",
    time: "08:30",
    metrics: {
      headline: { unit: "index", label: "Current general activity index" },
    },
  },
  fomc: {
    name: "FOMC decision",
    agency: "Federal Reserve",
    time: "14:00",
    metrics: {},
  },
  fomc_minutes: {
    name: "FOMC minutes",
    agency: "Federal Reserve",
    time: "14:00",
    metrics: {},
  },
};

export const PRINT_RELEASES = Object.keys(RELEASES).filter((id) => id !== "fomc" && id !== "fomc_minutes");

export function isPrintRelease(id: string): boolean {
  return PRINT_RELEASES.includes(id);
}

export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function percentChange(current: number, previous: number, digits = 1): number {
  return roundTo((current / previous - 1) * 100, digits);
}

export function nyNow(now = DateTime.now()): DateTime {
  return now.setZone(ZONE);
}

export function atNewYork(date: string, time: string): DateTime {
  const parsed = DateTime.fromISO(`${date}T${time}`, { zone: ZONE });
  if (!parsed.isValid) throw new Error(`Invalid New York timestamp ${date} ${time}`);
  return parsed;
}

export function weekBounds(now = DateTime.now()): { from: string; to: string } {
  const local = nyNow(now);
  const monday = local.minus({ days: local.weekday - 1 }).startOf("day");
  const friday = monday.plus({ days: 4 });
  return { from: monday.toISODate()!, to: friday.toISODate()! };
}

export function inPollWindow(
  now: DateTime,
  date: string,
  time: string,
  windowMinutes: number,
): boolean {
  const start = atNewYork(date, time);
  const end = start.plus({ minutes: windowMinutes });
  const instant = now.setZone(ZONE);
  return instant >= start && instant < end;
}

export function previousPeriod(period: string): string | null {
  const month = /^(\d{4})-(\d{2})$/.exec(period);
  if (month) {
    const cursor = DateTime.fromObject(
      { year: Number(month[1]), month: Number(month[2]), day: 1 },
      { zone: ZONE },
    ).minus({ months: 1 });
    return cursor.toFormat("yyyy-MM");
  }
  const quarter = /^(\d{4})-Q([1-4])$/.exec(period);
  if (quarter) {
    const year = Number(quarter[1]);
    const q = Number(quarter[2]);
    return q === 1 ? `${year - 1}-Q4` : `${year}-Q${q - 1}`;
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(period);
  if (day) {
    const cursor = DateTime.fromISO(period, { zone: ZONE }).minus({ days: 7 });
    return cursor.toISODate();
  }
  return null;
}

export function comparePeriods(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function nthWeekday(year: number, month: number, weekday: number, n: number): DateTime {
  let cursor = DateTime.fromObject({ year, month, day: 1 }, { zone: ZONE });
  while (cursor.weekday !== weekday) cursor = cursor.plus({ days: 1 });
  return cursor.plus({ weeks: n - 1 });
}

function lastWeekday(year: number, month: number, weekday: number): DateTime {
  let cursor = DateTime.fromObject({ year, month, day: 1 }, { zone: ZONE }).endOf("month").startOf("day");
  while (cursor.weekday !== weekday) cursor = cursor.minus({ days: 1 });
  return cursor;
}

function observed(day: DateTime): DateTime {
  if (day.weekday === 6) return day.minus({ days: 1 });
  if (day.weekday === 7) return day.plus({ days: 1 });
  return day;
}

export function federalHolidays(year: number): Set<string> {
  const fixed = [
    observed(DateTime.fromObject({ year, month: 1, day: 1 }, { zone: ZONE })),
    observed(DateTime.fromObject({ year, month: 6, day: 19 }, { zone: ZONE })),
    observed(DateTime.fromObject({ year, month: 7, day: 4 }, { zone: ZONE })),
    observed(DateTime.fromObject({ year, month: 11, day: 11 }, { zone: ZONE })),
    observed(DateTime.fromObject({ year, month: 12, day: 25 }, { zone: ZONE })),
  ];
  const floating = [
    nthWeekday(year, 1, 1, 3),
    nthWeekday(year, 2, 1, 3),
    lastWeekday(year, 5, 1),
    nthWeekday(year, 9, 1, 1),
    nthWeekday(year, 10, 1, 2),
    nthWeekday(year, 11, 4, 4),
  ];
  return new Set([...fixed, ...floating].map((day) => day.toISODate()!));
}

export function isBusinessDay(day: DateTime, holidays: Set<string>): boolean {
  return day.weekday <= 5 && !holidays.has(day.toISODate()!);
}

export function claimsReleaseDates(fromIso: string, toIso: string): string[] {
  const start = DateTime.fromISO(fromIso, { zone: ZONE }).startOf("day");
  const end = DateTime.fromISO(toIso, { zone: ZONE }).startOf("day");
  const years = new Set<number>();
  for (let year = start.year - 1; year <= end.year + 1; year += 1) years.add(year);
  const holidays = new Set<string>();
  for (const year of years) for (const day of federalHolidays(year)) holidays.add(day);
  const dates: string[] = [];
  let cursor = start;
  while (cursor <= end) {
    if (cursor.weekday === 4) {
      const iso = cursor.toISODate()!;
      dates.push(holidays.has(iso) ? cursor.minus({ days: 1 }).toISODate()! : iso);
    }
    cursor = cursor.plus({ days: 1 });
  }
  return dates;
}

export function monthBusinessDays(year: number, month: number): string[] {
  const holidays = federalHolidays(year);
  const days: string[] = [];
  let cursor = DateTime.fromObject({ year, month, day: 1 }, { zone: ZONE });
  while (cursor.month === month) {
    if (isBusinessDay(cursor, holidays)) days.push(cursor.toISODate()!);
    cursor = cursor.plus({ days: 1 });
  }
  return days;
}

export interface RuleEntry {
  release: string;
  period: string;
  date: string;
  time: string;
  agency: string;
  estimate: string | null;
}

export function ruleCalendar(fromIso: string, toIso: string): RuleEntry[] {
  const entries: RuleEntry[] = [];
  for (const date of claimsReleaseDates(fromIso, toIso)) {
    const weekEnding = DateTime.fromISO(date, { zone: ZONE });
    const saturday = weekEnding.weekday === 4 ? weekEnding.minus({ days: 5 }) : weekEnding.minus({ days: 4 });
    entries.push({
      release: "claims",
      period: saturday.toISODate()!,
      date,
      time: "08:30",
      agency: "DOL",
      estimate: null,
    });
  }
  const start = DateTime.fromISO(fromIso, { zone: ZONE });
  const end = DateTime.fromISO(toIso, { zone: ZONE });
  let cursor = start.startOf("month");
  while (cursor <= end.endOf("month")) {
    const days = monthBusinessDays(cursor.year, cursor.month);
    const reference = cursor.minus({ months: 1 }).toFormat("yyyy-MM");
    if (days[0] && days[0] >= fromIso && days[0] <= toIso) {
      entries.push({
        release: "ism_manufacturing",
        period: reference,
        date: days[0],
        time: "10:00",
        agency: "ISM",
        estimate: null,
      });
    }
    if (days[2] && days[2] >= fromIso && days[2] <= toIso) {
      entries.push({
        release: "ism_services",
        period: reference,
        date: days[2],
        time: "10:00",
        agency: "ISM",
        estimate: null,
      });
    }
    cursor = cursor.plus({ months: 1 });
  }
  return entries;
}

export function calendarId(release: string, period: string, date: string): string {
  return `${release}:${period}:${date}`;
}

export function isPeriod(value: string): boolean {
  return /^\d{4}-\d{2}$/.test(value) || /^\d{4}-Q[1-4]$/.test(value) || /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && DateTime.fromISO(value).isValid;
}

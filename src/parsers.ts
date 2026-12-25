import { DateTime } from "luxon";
import { ZONE, percentChange, roundTo } from "./domain.js";

export interface Observation {
  series: string;
  period: string;
  value: number;
}

export interface Actuals {
  period: string;
  values: Record<string, number>;
  estimate?: string | null;
  detail?: Record<string, unknown>;
  sourceUrl?: string | null;
  releasedAt?: string | null;
  source?: string;
}

interface BlsPoint {
  year?: string;
  period?: string;
  value?: string;
  calculations?: { pct_changes?: Record<string, string>; net_changes?: Record<string, string> };
}

export function parseBlsResponse(payload: unknown): Observation[] {
  const root = payload as { Results?: { series?: Array<{ seriesID?: string; data?: BlsPoint[] }> } | Array<{ series?: Array<{ seriesID?: string; data?: BlsPoint[] }> }> };
  const results = root.Results;
  const series = Array.isArray(results) ? results.flatMap((item) => item.series ?? []) : results?.series ?? [];
  const observations: Observation[] = [];
  for (const item of series) {
    const id = item.seriesID ?? "";
    for (const point of item.data ?? []) {
      if (!point.year || !point.period || point.value == null || point.value === "-" || point.value === "") continue;
      const period = blsPeriod(point.year, point.period);
      if (!period) continue;
      const value = Number(point.value);
      if (!Number.isFinite(value)) continue;
      observations.push({ series: id, period, value });
    }
  }
  return observations;
}

export function blsCalculations(payload: unknown): Map<string, { mom?: number; yoy?: number; diff?: number }> {
  const root = payload as { Results?: { series?: Array<{ seriesID?: string; data?: BlsPoint[] }> } };
  const map = new Map<string, { mom?: number; yoy?: number; diff?: number }>();
  for (const item of root.Results?.series ?? []) {
    for (const point of item.data ?? []) {
      if (!point.year || !point.period || !point.calculations) continue;
      const period = blsPeriod(point.year, point.period);
      if (!period) continue;
      const pct = point.calculations.pct_changes ?? {};
      const net = point.calculations.net_changes ?? {};
      const mom = numberOrUndefined(pct["1"]);
      const yoy = numberOrUndefined(pct["12"] ?? pct["3"]);
      const diff = numberOrUndefined(net["1"]);
      if (mom == null && yoy == null && diff == null) continue;
      map.set(`${item.seriesID}:${period}`, { mom, yoy, diff });
    }
  }
  return map;
}

function blsPeriod(year: string, period: string): string | null {
  if (/^M(0[1-9]|1[0-2])$/.test(period)) return `${year}-${period.slice(1)}`;
  if (/^Q0[1-4]$/.test(period)) return `${year}-Q${Number(period.slice(1))}`;
  return null;
}

function numberOrUndefined(value: string | undefined): number | undefined {
  if (value == null || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function seriesMap(observations: Observation[], series: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const observation of observations) {
    if (observation.series === series) map.set(observation.period, observation.value);
  }
  return map;
}

function monthlyActuals(
  observations: Observation[],
  specs: Array<{ metric: string; series: string; transform: "mom" | "yoy" | "diff" | "level"; digits?: number }>,
): Actuals[] {
  const maps = new Map(specs.map((spec) => [spec.series, seriesMap(observations, spec.series)]));
  const periods = [...new Set(specs.flatMap((spec) => [...(maps.get(spec.series)?.keys() ?? [])]))].sort();
  const rows: Actuals[] = [];
  for (const period of periods) {
    const values: Record<string, number> = {};
    for (const spec of specs) {
      const map = maps.get(spec.series)!;
      const current = map.get(period);
      if (current == null) continue;
      if (spec.transform === "level") {
        values[spec.metric] = spec.digits == null ? current : roundTo(current, spec.digits);
        continue;
      }
      const [year, month] = period.split("-").map(Number);
      const previousDate = DateTime.fromObject({ year, month, day: 1 }, { zone: ZONE }).minus(
        spec.transform === "yoy" ? { months: 12 } : { months: 1 },
      );
      const previous = map.get(previousDate.toFormat("yyyy-MM"));
      if (previous == null || (spec.transform !== "diff" && previous === 0)) continue;
      values[spec.metric] =
        spec.transform === "diff" ? roundTo(current - previous, spec.digits ?? 0) : percentChange(current, previous, spec.digits ?? 1);
    }
    if (Object.keys(values).length) rows.push({ period, values });
  }
  return rows;
}

export function deriveCpi(observations: Observation[]): Actuals[] {
  return monthlyActuals(observations, [
    { metric: "headline_mm", series: "CUSR0000SA0", transform: "mom" },
    { metric: "headline_yy", series: "CUUR0000SA0", transform: "yoy" },
    { metric: "core_mm", series: "CUSR0000SA0L1E", transform: "mom" },
    { metric: "core_yy", series: "CUUR0000SA0L1E", transform: "yoy" },
  ]);
}

export function deriveJobs(observations: Observation[]): Actuals[] {
  return monthlyActuals(observations, [
    { metric: "nfp", series: "CES0000000001", transform: "diff", digits: 0 },
    { metric: "unemployment", series: "LNS14000000", transform: "level", digits: 1 },
    { metric: "ahe_mm", series: "CES0500000003", transform: "mom" },
    { metric: "ahe_yy", series: "CES0500000003", transform: "yoy" },
  ]);
}

export function derivePpi(observations: Observation[]): Actuals[] {
  return monthlyActuals(observations, [
    { metric: "final_demand_mm", series: "WPSFD4", transform: "mom" },
    { metric: "final_demand_yy", series: "WPUFD4", transform: "yoy" },
    { metric: "core_mm", series: "WPSFD49104", transform: "mom" },
    { metric: "core_yy", series: "WPUFD49104", transform: "yoy" },
  ]);
}

export function deriveJolts(observations: Observation[]): Actuals[] {
  return monthlyActuals(observations, [
    { metric: "openings", series: "JTS000000000000000JOL", transform: "level" },
    { metric: "hires", series: "JTS000000000000000HIL", transform: "level" },
    { metric: "quits", series: "JTS000000000000000QUL", transform: "level" },
  ]);
}

export function deriveEci(observations: Observation[]): Actuals[] {
  const total = seriesMap(observations, "CIS1010000000000Q");
  const wages = seriesMap(observations, "CIS1020000000000Q");
  const yoy = seriesMap(observations, "CIU1010000000000A");
  const periods = [...new Set([...total.keys(), ...wages.keys(), ...yoy.keys()])].sort();
  return periods.map((period) => {
    const values: Record<string, number> = {};
    if (total.has(period)) values.total_comp_qq = total.get(period)!;
    if (wages.has(period)) values.wages_qq = wages.get(period)!;
    if (yoy.has(period)) values.total_comp_yy = yoy.get(period)!;
    return { period, values };
  });
}

export function deriveBlsRelease(release: string, observations: Observation[]): Actuals[] {
  switch (release) {
    case "cpi":
      return deriveCpi(observations);
    case "jobs":
      return deriveJobs(observations);
    case "ppi":
      return derivePpi(observations);
    case "jolts":
      return deriveJolts(observations);
    case "eci":
      return deriveEci(observations);
    default:
      return [];
  }
}

interface BeaRow {
  TableName?: string;
  LineNumber?: string;
  LineDescription?: string;
  TimePeriod?: string;
  DataValue?: string;
  Frequency?: string;
}

export function parseBeaResponse(payload: unknown): BeaRow[] {
  const root = payload as { BEAAPI?: { Results?: { Data?: BeaRow[] } | BeaRow[]; Error?: { ErrorDetail?: string } } };
  const results = root.BEAAPI?.Results;
  if (!results || Array.isArray(results)) return Array.isArray(results) ? results : [];
  return results.Data ?? [];
}

function beaPeriod(time: string): string | null {
  const month = /^(\d{4})M(\d{2})$/.exec(time);
  if (month) return `${month[1]}-${month[2]}`;
  const quarter = /^(\d{4})Q([1-4])$/.exec(time);
  if (quarter) return `${quarter[1]}-Q${quarter[2]}`;
  return null;
}

function beaNumber(value: string | undefined): number | null {
  if (!value || value === "..." ) return null;
  const parsed = Number(value.replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

export function deriveBea(rows: BeaRow[]): { pce: Actuals[]; gdp: Actuals[] } {
  const priceMom = new Map<string, { headline?: number; core?: number }>();
  const priceIndex = new Map<string, { headline?: number; core?: number }>();
  const spending = new Map<string, number>();
  const gdp = new Map<string, number>();
  const coreQ = new Map<string, number>();
  for (const row of rows) {
    const period = row.TimePeriod ? beaPeriod(row.TimePeriod) : null;
    const value = beaNumber(row.DataValue);
    if (!period || value == null) continue;
    const description = (row.LineDescription ?? "").toLowerCase();
    const table = row.TableName ?? "";
    const marketBased = description.includes("market-based");
    const core = description.includes("excluding food and energy") && !marketBased && !description.includes("housing");
    const headline =
      (row.LineNumber === "1" || description.startsWith("personal consumption expenditures")) &&
      !core &&
      !marketBased &&
      !description.includes("excluding");
    if (table === "T20807" && (row.Frequency === "M" || period.includes("-"))) {
      const bucket = priceMom.get(period) ?? {};
      if (core) bucket.core = value;
      else if (headline && (bucket.headline == null || row.LineNumber === "1")) bucket.headline = value;
      priceMom.set(period, bucket);
    }
    if (table === "T20804") {
      const bucket = priceIndex.get(period) ?? {};
      if (core) bucket.core = value;
      else if (headline && (bucket.headline == null || row.LineNumber === "1")) bucket.headline = value;
      priceIndex.set(period, bucket);
    }
    if ((table === "T20805" || table === "T20600") && headline) {
      if (!spending.has(period) || row.LineNumber === "1") spending.set(period, value);
    }
    if (table === "T10101" && (description.includes("gross domestic product") || row.LineNumber === "1") && !description.includes("deflator")) {
      if (!gdp.has(period) || row.LineNumber === "1") gdp.set(period, value);
    }
    if (table === "T20307" && core && period.includes("Q")) coreQ.set(period, value);
  }
  const pcePeriods = [...new Set([...priceMom.keys(), ...priceIndex.keys(), ...spending.keys()])].sort();
  const pce: Actuals[] = [];
  for (const period of pcePeriods) {
    const values: Record<string, number> = {};
    const mom = priceMom.get(period);
    if (mom?.headline != null) values.headline_mm = mom.headline;
    if (mom?.core != null) values.core_mm = mom.core;
    const index = priceIndex.get(period);
    const yearAgo = previousYear(period);
    const priorIndex = yearAgo ? priceIndex.get(yearAgo) : undefined;
    if (index?.headline != null && priorIndex?.headline) values.headline_yy = percentChange(index.headline, priorIndex.headline, 1);
    if (index?.core != null && priorIndex?.core) values.core_yy = percentChange(index.core, priorIndex.core, 1);
    const level = spending.get(period);
    const priorLevel = previousMonth(period) ? spending.get(previousMonth(period)!) : undefined;
    if (level != null && priorLevel) values.spending_mm = percentChange(level, priorLevel, 1);
    if (Object.keys(values).length) pce.push({ period, values });
  }
  const gdpRows: Actuals[] = [];
  for (const period of [...gdp.keys()].sort()) {
    const values: Record<string, number> = { real_qq_saar: gdp.get(period)! };
    if (coreQ.has(period)) values.core_pce_qq = coreQ.get(period)!;
    gdpRows.push({ period, values });
  }
  return { pce, gdp: gdpRows };
}

function previousMonth(period: string): string | null {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) return null;
  return DateTime.fromObject({ year: Number(match[1]), month: Number(match[2]), day: 1 }, { zone: ZONE })
    .minus({ months: 1 })
    .toFormat("yyyy-MM");
}

function previousYear(period: string): string | null {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) return null;
  return `${Number(match[1]) - 1}-${match[2]}`;
}

export interface CensusRow {
  category: string;
  period: string;
  value: number;
  dataType: string;
  seasonal: string;
}

export function parseCensusRows(payload: unknown): CensusRow[] {
  if (!Array.isArray(payload) || payload.length < 2) return [];
  const header = (payload[0] as unknown[]).map((cell) => String(cell));
  const index = (name: string) => header.indexOf(name);
  const rows: CensusRow[] = [];
  for (const raw of payload.slice(1) as unknown[][]) {
    const cell = (name: string) => {
      const at = index(name);
      return at >= 0 ? String(raw[at] ?? "") : "";
    };
    const value = Number(cell("cell_value").replace(/,/g, ""));
    const time = cell("time") || cell("time_slot_date");
    const period = /^\d{4}-\d{2}/.test(time) ? time.slice(0, 7) : "";
    if (!period || !Number.isFinite(value)) continue;
    rows.push({
      category: cell("category_code"),
      period,
      value,
      dataType: cell("data_type_code"),
      seasonal: cell("seasonally_adj"),
    });
  }
  return rows.filter((row) => row.dataType === "SM" && /^(yes|y|1|true)$/i.test(row.seasonal));
}

export function deriveRetail(rows: CensusRow[]): Actuals[] {
  const byCategory = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const map = byCategory.get(row.category) ?? new Map<string, number>();
    map.set(row.period, row.value);
    byCategory.set(row.category, map);
  }
  const total = byCategory.get("44X72") ?? new Map<string, number>();
  const autos = byCategory.get("441") ?? new Map<string, number>();
  const building = byCategory.get("444") ?? new Map<string, number>();
  const gas = byCategory.get("447") ?? new Map<string, number>();
  const food = byCategory.get("722") ?? new Map<string, number>();
  const periods = [...total.keys()].sort();
  const actuals: Actuals[] = [];
  for (const period of periods) {
    const prior = previousMonth(period);
    if (!prior) continue;
    const values: Record<string, number> = {};
    const headline = total.get(period);
    const headlinePrior = total.get(prior);
    if (headline != null && headlinePrior) values.headline_mm = percentChange(headline, headlinePrior, 1);
    const ex = minus(headline, autos.get(period));
    const exPrior = minus(headlinePrior, autos.get(prior));
    if (ex != null && exPrior) values.ex_autos_mm = percentChange(ex, exPrior, 1);
    const control = minus(ex, building.get(period), gas.get(period), food.get(period));
    const controlPrior = minus(exPrior, building.get(prior), gas.get(prior), food.get(prior));
    if (control != null && controlPrior) values.control_mm = percentChange(control, controlPrior, 1);
    if (Object.keys(values).length) actuals.push({ period, values });
  }
  return actuals;
}

function minus(base: number | null | undefined, ...parts: Array<number | null | undefined>): number | null {
  if (base == null || parts.some((part) => part == null)) return null;
  return parts.reduce((sum: number, part) => sum - (part ?? 0), base);
}

export function parseDolClaims(text: string): Actuals | null {
  const flat = text.replace(/\s+/g, " ");
  const initial = /week ending ([A-Z][a-z]+ \d{1,2})(?:,\s*(\d{4}))?.{0,180}?seasonally adjusted initial claims was ([0-9,]+)/i.exec(flat);
  const continuing =
    /seasonally adjusted insured unemployment during the week ending ([A-Z][a-z]+ \d{1,2})(?:,\s*(\d{4}))?.{0,80}?was ([0-9,]+)/i.exec(
      flat,
    );
  if (!initial) return null;
  const yearHint = initial[2] ? Number(initial[2]) : continuing?.[2] ? Number(continuing[2]) : DateTime.now().setZone(ZONE).year;
  const initialDate = claimDate(initial[1], yearHint);
  if (!initialDate) return null;
  const values: Record<string, number> = { initial: Number(initial[3].replace(/,/g, "")) };
  const detail: Record<string, unknown> = {};
  if (continuing) {
    values.continuing = Number(continuing[3].replace(/,/g, ""));
    const continuingDate = claimDate(continuing[1], continuing[2] ? Number(continuing[2]) : yearHint);
    if (continuingDate) detail.continuing_week = continuingDate;
  }
  return { period: initialDate, values, detail };
}

function claimDate(monthDay: string, year: number): string | null {
  const parsed = DateTime.fromFormat(`${monthDay} ${year}`, "LLLL d yyyy", { zone: ZONE });
  return parsed.isValid ? parsed.toISODate() : null;
}

export interface FredPoint {
  date: string;
  value: number;
}

export function parseFredObservations(payload: unknown): FredPoint[] {
  const rows = (payload as { observations?: Array<{ date?: string; value?: string }> }).observations ?? [];
  const points: FredPoint[] = [];
  for (const row of rows) {
    if (!row.date || !row.value || row.value === ".") continue;
    const value = Number(row.value);
    if (!Number.isFinite(value)) continue;
    points.push({ date: row.date, value });
  }
  return points;
}

export function parseFredCsv(csv: string): FredPoint[] {
  const points: FredPoint[] = [];
  for (const line of csv.split(/\r?\n/).slice(1)) {
    const [date, raw] = line.split(",");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") || !raw || raw === ".") continue;
    const value = Number(raw);
    if (Number.isFinite(value)) points.push({ date, value });
  }
  return points;
}

export function fredActuals(
  points: FredPoint[],
  metric: string,
  transform: "level" | "mom" | "yoy" | "diff",
  frequency: "monthly" | "weekly" | "quarterly",
  digits = 1,
): Actuals[] {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const byPeriod = new Map<string, number>();
  for (const point of sorted) {
    byPeriod.set(fredPeriod(point.date, frequency), point.value);
  }
  const actuals: Actuals[] = [];
  for (let index = 0; index < sorted.length; index += 1) {
    const current = sorted[index];
    const period = fredPeriod(current.date, frequency);
    if (transform === "level") {
      actuals.push({ period, values: { [metric]: digits === 0 ? roundTo(current.value, 0) : current.value } });
      continue;
    }
    let previousValue: number | undefined;
    if (frequency === "monthly") {
      const priorKey = transform === "yoy" ? previousYear(period) : previousMonth(period);
      previousValue = priorKey ? byPeriod.get(priorKey) : undefined;
    } else if (frequency === "quarterly") {
      const priorKey = transform === "yoy" ? previousQuarterYear(period) : previousQuarter(period);
      previousValue = priorKey ? byPeriod.get(priorKey) : undefined;
    } else {
      const lag = transform === "yoy" ? 52 : 1;
      previousValue = sorted[index - lag]?.value;
    }
    if (previousValue == null || (transform !== "diff" && previousValue === 0)) continue;
    const value =
      transform === "diff" ? roundTo(current.value - previousValue, 0) : percentChange(current.value, previousValue, digits);
    actuals.push({ period, values: { [metric]: value } });
  }
  return actuals;
}

function previousQuarter(period: string): string | null {
  const match = /^(\d{4})-Q([1-4])$/.exec(period);
  if (!match) return null;
  const year = Number(match[1]);
  const q = Number(match[2]);
  return q === 1 ? `${year - 1}-Q4` : `${year}-Q${q - 1}`;
}

function previousQuarterYear(period: string): string | null {
  const match = /^(\d{4})-Q([1-4])$/.exec(period);
  if (!match) return null;
  return `${Number(match[1]) - 1}-Q${match[2]}`;
}

function fredPeriod(date: string, frequency: "monthly" | "weekly" | "quarterly"): string {
  if (frequency === "weekly") return date;
  if (frequency === "monthly") return date.slice(0, 7);
  const month = Number(date.slice(5, 7));
  return `${date.slice(0, 4)}-Q${Math.ceil(month / 3)}`;
}

export interface CalendarEntry {
  release: string;
  period: string;
  date: string;
  time: string;
  agency: string;
  estimate: string | null;
  sourceUrl?: string | null;
}

export function parseIcsCalendar(ics: string): CalendarEntry[] {
  const unfolded = ics.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
  const entries: CalendarEntry[] = [];
  for (const block of unfolded.split("BEGIN:VEVENT").slice(1)) {
    const summary = (field(block, "SUMMARY") ?? "").replace(/\\,/g, ",").replace(/\\n/g, " ");
    const start = field(block, "DTSTART");
    if (!summary || !start) continue;
    const instant = DateTime.fromFormat(start.replace(/Z$/, ""), "yyyyMMdd'T'HHmmss", { zone: "utc" }).setZone(ZONE);
    if (!instant.isValid) continue;
    const mapped = mapBeaSummary(summary);
    if (!mapped) continue;
    entries.push({
      ...mapped,
      date: instant.toISODate()!,
      time: instant.toFormat("HH:mm"),
      agency: "BEA",
      sourceUrl: "https://www.bea.gov/news/schedule",
    });
  }
  return entries;
}

function field(block: string, name: string): string | null {
  const match = new RegExp(`(?:^|\\n)${name}[^:]*:([^\\n]+)`).exec(block);
  return match ? match[1].trim() : null;
}

function mapBeaSummary(summary: string): { release: string; period: string; estimate: string | null } | null {
  if (/by state|by county|distribution|experimental|industry/i.test(summary) && !/^GDP \(Third Estimate\)/i.test(summary)) {
    return null;
  }
  if (/^Personal Income and Outlays,/i.test(summary)) {
    const month = /,\s+([A-Z][a-z]+)\s+(\d{4})/.exec(summary);
    if (!month) return null;
    const index = monthIndex(month[1]);
    if (!index) return null;
    return { release: "pce", period: `${month[2]}-${index}`, estimate: null };
  }
  if (!/^GDP \(|^Gross Domestic Product,/i.test(summary)) return null;
  const quarter = /(\d)(?:st|nd|rd|th)\s+Quarter(?:\s+and\s+Year)?\s+(\d{4})/i.exec(summary);
  if (!quarter) return null;
  const estimate = /advance/i.test(summary)
    ? "advance"
    : /second/i.test(summary)
      ? "second"
      : /third/i.test(summary)
        ? "third"
        : /updated/i.test(summary)
          ? "updated"
          : null;
  return { release: "gdp", period: `${quarter[2]}-Q${quarter[1]}`, estimate };
}

function monthIndex(name: string): string | null {
  const index = ["january","february","march","april","may","june","july","august","september","october","november","december"].indexOf(
    name.toLowerCase(),
  );
  return index >= 0 ? String(index + 1).padStart(2, "0") : null;
}

const BLS_RELEASES: Array<[RegExp, string]> = [
  [/consumer price index/i, "cpi"],
  [/employment situation/i, "jobs"],
  [/producer price index/i, "ppi"],
  [/job openings and labor turnover/i, "jolts"],
  [/employment cost index/i, "eci"],
];

export function parseBlsIcs(ics: string): CalendarEntry[] {
  const unfolded = ics.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
  const entries: CalendarEntry[] = [];
  for (const block of unfolded.split("BEGIN:VEVENT").slice(1)) {
    const summary = (field(block, "SUMMARY") ?? "").replace(/\\,/g, " ");
    const start = field(block, "DTSTART");
    if (!summary || !start) continue;
    const mapped = BLS_RELEASES.find(([pattern]) => pattern.test(summary));
    if (!mapped) continue;
    const instant = start.endsWith("Z")
      ? DateTime.fromFormat(start.replace(/Z$/, ""), "yyyyMMdd'T'HHmmss", { zone: "utc" }).setZone(ZONE)
      : DateTime.fromFormat(start.slice(0, 8), "yyyyMMdd", { zone: ZONE });
    if (!instant.isValid) continue;
    const explicit = explicitPeriod(summary);
    entries.push({
      release: mapped[1],
      period: explicit ?? impliedBlsPeriod(mapped[1], instant),
      date: instant.toISODate()!,
      time: start.endsWith("Z") ? instant.toFormat("HH:mm") : "08:30",
      agency: "BLS",
      estimate: null,
      sourceUrl: "https://www.bls.gov/schedule/news_release/",
    });
  }
  return entries;
}

function explicitPeriod(summary: string): string | null {
  const quarter = /([1-4])(?:st|nd|rd|th)\s+quarter\s+(20\d{2})/i.exec(summary);
  if (quarter) return `${quarter[2]}-Q${quarter[1]}`;
  const named = /(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})/i.exec(summary);
  if (!named) return null;
  const month = monthIndex(named[1]);
  return month ? `${named[2]}-${month}` : null;
}

function impliedBlsPeriod(release: string, instant: DateTime): string {
  if (release === "jolts") return instant.minus({ months: 2 }).toFormat("yyyy-MM");
  if (release === "eci") {
    const ended = instant.minus({ months: 1 });
    const quarter = Math.ceil(ended.month / 3);
    return `${ended.year}-Q${quarter}`;
  }
  return instant.minus({ months: 1 }).toFormat("yyyy-MM");
}

export function parseRetailSchedule(html: string): CalendarEntry[] {
  const section = /Advance Monthly Retail Trade Report([\s\S]*?)<h2/i.exec(html)?.[1] ?? html;
  const rows = [...section.matchAll(/>([A-Z][a-z]+ \d{4})<\/td>\s*<td[^>]*>\s*([A-Z][a-z]+ \d{1,2}, \d{4})/g)];
  const entries: CalendarEntry[] = [];
  for (const row of rows) {
    const reference = DateTime.fromFormat(row[1], "LLLL yyyy", { zone: ZONE });
    const release = DateTime.fromFormat(row[2], "LLLL d, yyyy", { zone: ZONE });
    if (!reference.isValid || !release.isValid) continue;
    entries.push({
      release: "retail",
      period: reference.toFormat("yyyy-MM"),
      date: release.toISODate()!,
      time: "08:30",
      agency: "Census",
      estimate: null,
      sourceUrl: "https://www.census.gov/retail/release_schedule.html",
    });
  }
  return entries;
}

export interface FomcMeeting {
  date: string;
  sep: boolean;
  statementUrl: string | null;
}

export function parseFomcCalendar(html: string): FomcMeeting[] {
  const meetings: FomcMeeting[] = [];
  const years = [...html.matchAll(/<a id="\d+">(\d{4}) FOMC Meetings<\/a>/g)];
  for (let index = 0; index < years.length; index += 1) {
    const year = Number(years[index][1]);
    const slice = html.slice(years[index].index ?? 0, years[index + 1]?.index ?? html.length);
    const blocks = slice.split('<div class="row fomc-meeting').slice(1);
    for (const block of blocks) {
      const month = /fomc-meeting__month[\s\S]*?<strong>([A-Za-z]+)<\/strong>/.exec(block)?.[1];
      const days = /fomc-meeting__date[\s\S]*?>\s*([0-9*\/\-\s]+)\s*</.exec(block)?.[1] ?? "";
      if (!month) continue;
      const end = /(\d+)\s*\**\s*$/.exec(days.replace(/<[^>]+>/g, ""));
      if (!end) continue;
      const date = DateTime.fromFormat(`${month} ${end[1]} ${year}`, "LLLL d yyyy", { zone: ZONE });
      if (!date.isValid) continue;
      const statement = /href="(\/newsevents\/pressreleases\/monetary\d{8}a\.htm)"/.exec(block)?.[1] ?? null;
      meetings.push({
        date: date.toISODate()!,
        sep: days.includes("*") || /Projection Materials/i.test(block),
        statementUrl: statement ? `https://www.federalreserve.gov${statement}` : null,
      });
    }
  }
  return meetings;
}

export interface FomcDecision {
  targetLow: number;
  targetHigh: number;
  changeBps: number;
  voteFor: number | null;
  voteAgainst: number | null;
  dissents: string[];
}

export function parseFomcStatement(html: string): FomcDecision | null {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/\s+/g, " ");
  const action =
    /decided to (raise|lower|maintain) the target range for the federal funds rate(?: by ([0-9/.\- ]+?) (percentage points?|basis points?))? (?:to|at) ([0-9/.\-]+) to ([0-9/.\-]+) percent/i.exec(
      text,
    );
  if (!action) return null;
  const direction = action[1].toLowerCase();
  const changeBps = direction === "maintain" ? 0 : signedBps(direction, action[2] ?? "", action[3] ?? "");
  const tally = /by an?\s+(\d+)\s*-\s*(\d+)\s+vote/i.exec(text);
  const dissentStart = /Voting against.*?(?:was|were)\s+/i.exec(text);
  let dissentClause = "";
  if (dissentStart) {
    const rest = text.slice(dissentStart.index + dissentStart[0].length);
    let end = rest.length;
    for (let index = 0; index < rest.length; index += 1) {
      const previous = rest[index - 1] ?? "";
      const before = rest[index - 2] ?? " ";
      const initial = /^[A-Za-z]$/.test(previous) && /\s/.test(before);
      if (rest[index] === "." && !initial) {
        end = index;
        break;
      }
    }
    dissentClause = rest.slice(0, end);
  }
  const dissents = dissentClause
    ? dissentClause
        .split(/,| and /)
        .map((name) =>
          name
            .replace(/\b(?:Governor|Chair|Vice Chair|Chairman)\b/gi, "")
            .replace(/\.$/, "")
            .replace(/\s+/g, " ")
            .trim(),
        )
        .filter((name) => name && !/^none$/i.test(name))
    : [];
  return {
    targetLow: parseFedNumber(action[4]),
    targetHigh: parseFedNumber(action[5]),
    changeBps,
    voteFor: tally ? Number(tally[1]) : null,
    voteAgainst: tally ? Number(tally[2]) : dissents.length || null,
    dissents,
  };
}

function signedBps(direction: string, raw: string, unit = ""): number {
  const magnitude = /basis point/i.test(unit) || /basis point/i.test(raw) ? Number(raw.trim()) : fractionToBps(raw);
  const safe = Number.isFinite(magnitude) ? magnitude : 0;
  return direction === "lower" ? -safe : safe;
}

function fractionToBps(raw: string): number {
  const fraction = /(\d+)\s*\/\s*(\d+)/.exec(raw);
  if (fraction) return Math.round((Number(fraction[1]) / Number(fraction[2])) * 100);
  const value = Number(raw);
  return Number.isFinite(value) ? Math.round(value * 100) : 0;
}

export function parseFedNumber(token: string): number {
  const mixed = /^(\d+)(?:-(\d+)\s*\/\s*(\d+))?$/.exec(token.trim());
  if (!mixed) return Number(token);
  const whole = Number(mixed[1]);
  if (!mixed[2]) return whole;
  return roundTo(whole + Number(mixed[2]) / Number(mixed[3]), 2);
}

export interface SepMedians {
  years: string[];
  medians: Record<string, Record<string, number | null>>;
}

const SEP_VARIABLES: Array<[RegExp, string]> = [
  [/^Change in real GDP/i, "gdp"],
  [/^Unemployment rate/i, "unemployment"],
  [/^PCE inflation/i, "pce"],
  [/^Core PCE inflation/i, "core_pce"],
  [/^Federal funds rate/i, "federal_funds"],
];

export function parseSepTable(html: string): SepMedians | null {
  const table = /<table[^>]*class="[^"]*pubtables[^"]*"[\s\S]*?<\/table>/i.exec(html)?.[0];
  if (!table) return null;
  const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((match) =>
    [...match[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) =>
      cell[1]
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/gi, "")
        .replace(/\s+/g, " ")
        .trim(),
    ),
  );
  const header = rows.find((row) => row.some((cell) => /longer run/i.test(cell)));
  if (!header) return null;
  const longer = header.findIndex((cell) => /longer run/i.test(cell));
  const start = header.findIndex((cell) => /^\d{4}$/.test(cell));
  if (start < 0 || longer < start) return null;
  const years = header.slice(start, longer + 1).map((cell) => (/longer run/i.test(cell) ? "longer_run" : cell));
  const medians: Record<string, Record<string, number | null>> = {};
  for (const row of rows) {
    const label = row[0] ?? "";
    if (/projection$/i.test(label)) continue;
    const variable = SEP_VARIABLES.find(([pattern]) => pattern.test(label));
    if (!variable) continue;
    const values = row.slice(1, 1 + years.length);
    const record: Record<string, number | null> = {};
    years.forEach((year, index) => {
      const raw = values[index] ?? "";
      record[year] = raw && /^[0-9.]+$/.test(raw) ? Number(raw) : null;
    });
    medians[variable[1]] = record;
  }
  return Object.keys(medians).length ? { years: years.filter((year) => year !== "longer_run"), medians } : null;
}

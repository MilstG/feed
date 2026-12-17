import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AppConfig } from "./config.js";
import { redact } from "./config.js";
import { appRoot } from "./db.js";
import { atNewYork } from "./domain.js";
import { ismPeriodFromText, parseIsmReport } from "./ism.js";
import {
  deriveBea,
  deriveBlsRelease,
  deriveRetail,
  fredActuals,
  parseBeaResponse,
  parseBlsIcs,
  parseBlsResponse,
  parseCensusRows,
  parseDolClaims,
  parseFomcCalendar,
  parseFomcStatement,
  parseFredObservations,
  parseIcsCalendar,
  parseRetailSchedule,
  parseSepTable,
  type Actuals,
  type CalendarEntry,
  type FredPoint,
} from "./parsers.js";
import type { FomcRecord } from "./store.js";

const execFileAsync = promisify(execFile);
const USER_AGENT = "us-macro-feed/1.0 (personal research feed; contact via repository owner)";

const BLS_SERIES: Record<string, string[]> = {
  cpi: ["CUSR0000SA0", "CUUR0000SA0", "CUSR0000SA0L1E", "CUUR0000SA0L1E"],
  jobs: ["CES0000000001", "LNS14000000", "CES0500000003"],
  ppi: ["WPSFD4", "WPUFD4", "WPSFD49104", "WPUFD49104"],
  jolts: ["JTS000000000000000JOL", "JTS000000000000000HIL", "JTS000000000000000QUL"],
  eci: ["CIS1010000000000Q", "CIS1020000000000Q", "CIU1010000000000A"],
};

export const HISTORY_YEARS = 10;

export const FRED_SERIES: Record<string, Array<{ metric: string; id: string; transform: "level" | "mom" | "yoy" | "diff"; frequency: "monthly" | "weekly" | "quarterly"; digits?: number; shiftDays?: number }>> = {
  cpi: [
    { metric: "headline_mm", id: "CPIAUCSL", transform: "mom", frequency: "monthly" },
    { metric: "headline_yy", id: "CPIAUCNS", transform: "yoy", frequency: "monthly" },
    { metric: "core_mm", id: "CPILFESL", transform: "mom", frequency: "monthly" },
    { metric: "core_yy", id: "CPILFENS", transform: "yoy", frequency: "monthly" },
  ],
  jobs: [
    { metric: "nfp", id: "PAYEMS", transform: "diff", frequency: "monthly", digits: 0 },
    { metric: "unemployment", id: "UNRATE", transform: "level", frequency: "monthly", digits: 1 },
    { metric: "ahe_mm", id: "AHETPI", transform: "mom", frequency: "monthly" },
    { metric: "ahe_yy", id: "AHETPI", transform: "yoy", frequency: "monthly" },
  ],
  claims: [
    { metric: "initial", id: "ICSA", transform: "level", frequency: "weekly", digits: 0 },
    { metric: "continuing", id: "CCSA", transform: "level", frequency: "weekly", digits: 0, shiftDays: 7 },
  ],
  retail: [
    { metric: "headline_mm", id: "RSAFS", transform: "mom", frequency: "monthly" },
    { metric: "ex_autos_mm", id: "RSFSXMV", transform: "mom", frequency: "monthly" },
  ],
  gdp: [
    { metric: "real_qq_saar", id: "A191RL1Q225SBEA", transform: "level", frequency: "quarterly", digits: 1 },
    { metric: "core_pce_qq", id: "DPCCRV1Q225SBEA", transform: "level", frequency: "quarterly", digits: 1 },
  ],
  pce: [
    { metric: "headline_mm", id: "PCEPI", transform: "mom", frequency: "monthly" },
    { metric: "headline_yy", id: "PCEPI", transform: "yoy", frequency: "monthly" },
    { metric: "core_mm", id: "PCEPILFE", transform: "mom", frequency: "monthly" },
    { metric: "core_yy", id: "PCEPILFE", transform: "yoy", frequency: "monthly" },
    { metric: "spending_mm", id: "PCE", transform: "mom", frequency: "monthly" },
  ],
  jolts: [
    { metric: "openings", id: "JTSJOL", transform: "level", frequency: "monthly", digits: 0 },
    { metric: "hires", id: "JTSHIL", transform: "level", frequency: "monthly", digits: 0 },
    { metric: "quits", id: "JTSQUL", transform: "level", frequency: "monthly", digits: 0 },
  ],
};

export interface SourceBundle {
  actuals: Actuals[];
  source: string;
  sourceUrl: string;
}

export async function fetchPrimary(release: string, config: AppConfig): Promise<SourceBundle> {
  switch (release) {
    case "cpi":
    case "jobs":
    case "ppi":
    case "jolts":
    case "eci":
      return fetchBls(release, config);
    case "pce":
    case "gdp":
      return fetchBea(release, config);
    case "retail":
      return fetchCensus(config);
    case "claims":
      return fetchDol();
    case "ism_manufacturing":
    case "ism_services":
      return fetchIsm(release);
    default:
      throw new Error(`No primary source for ${release}`);
  }
}

export async function fetchFredBackup(release: string, config: AppConfig): Promise<SourceBundle | null> {
  const specs = FRED_SERIES[release];
  if (!specs || !config.fredApiKey) return null;
  const start = `${new Date().getFullYear() - HISTORY_YEARS - 2}-01-01`;
  const series = new Map<string, FredPoint[]>();
  for (const spec of specs) {
    if (series.has(spec.id)) continue;
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${spec.id}&api_key=${encodeURIComponent(config.fredApiKey)}&file_type=json&sort_order=asc&observation_start=${start}`;
    series.set(spec.id, parseFredObservations(await getJson(url)));
  }
  return { actuals: fredHistory(release, series), source: "fred", sourceUrl: "https://fred.stlouisfed.org/" };
}

export function fredHistory(release: string, series: Map<string, FredPoint[]>): Actuals[] {
  const floor = `${new Date().getFullYear() - HISTORY_YEARS + 1}`;
  const merged = new Map<string, Actuals>();
  for (const spec of FRED_SERIES[release] ?? []) {
    let points = series.get(spec.id) ?? [];
    if (spec.shiftDays) points = points.map((point) => ({ ...point, date: shiftDate(point.date, spec.shiftDays!) }));
    const rows = fredActuals(points, spec.metric, spec.transform, spec.frequency, spec.digits ?? 1);
    for (const row of rows) {
      if (row.period < floor) continue;
      const current = merged.get(row.period) ?? { period: row.period, values: {} };
      Object.assign(current.values, row.values);
      merged.set(row.period, current);
    }
  }
  return [...merged.values()];
}

let bundled: Promise<Record<string, Actuals[]>> | undefined;

export async function bundledHistory(release: string): Promise<Actuals[]> {
  bundled ??= readFile(join(appRoot(), "data", "history.json"), "utf8")
    .then((text) => (JSON.parse(text) as { releases: Record<string, Actuals[]> }).releases)
    .catch(() => ({}));
  return (await bundled)[release] ?? [];
}

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

async function fetchBls(release: string, config: AppConfig): Promise<SourceBundle> {
  const year = new Date().getFullYear();
  const body: Record<string, unknown> = {
    seriesid: BLS_SERIES[release],
    startyear: String(year - HISTORY_YEARS + 1),
    endyear: String(year),
  };
  if (config.blsApiKey) body.registrationkey = config.blsApiKey;
  const payload = await getJson("https://api.bls.gov/publicAPI/v2/timeseries/data/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const status = (payload as { status?: string; message?: string[] }).status;
  if (status && status !== "REQUEST_SUCCEEDED") {
    throw new Error(`BLS ${(payload as { message?: string[] }).message?.join("; ") || status}`);
  }
  return {
    actuals: deriveBlsRelease(release, parseBlsResponse(payload)),
    source: config.blsApiKey ? "bls" : "bls-unregistered",
    sourceUrl: "https://api.bls.gov/publicAPI/v2/timeseries/data/",
  };
}

async function fetchBea(release: string, config: AppConfig): Promise<SourceBundle> {
  if (!config.beaApiKey) throw new Error("BEA_API_KEY is not set");
  const year = new Date().getFullYear();
  const years = `${year - 2},${year - 1},${year}`;
  const tables = release === "pce" ? ["T20807", "T20804", "T20805"] : ["T10101", "T20307"];
  const rows = [];
  for (const table of tables) {
    const frequency = table === "T10101" || table === "T20307" ? "Q" : "M";
    const url =
      `https://apps.bea.gov/api/data/?UserID=${encodeURIComponent(config.beaApiKey)}` +
      `&method=GetData&DataSetName=NIPA&TableName=${table}&Frequency=${frequency}&Year=${years}&ResultFormat=JSON`;
    const payload = await getJson(url);
    rows.push(...parseBeaResponse(payload));
  }
  const derived = deriveBea(rows);
  return {
    actuals: release === "pce" ? derived.pce : derived.gdp,
    source: "bea",
    sourceUrl: "https://apps.bea.gov/api/data/",
  };
}

async function fetchCensus(config: AppConfig): Promise<SourceBundle> {
  if (!config.censusApiKey) throw new Error("CENSUS_API_KEY is not set");
  const year = new Date().getFullYear();
  const categories = ["44X72", "441", "444", "447", "722"];
  const rows = [];
  for (const yearValue of [year - 1, year]) {
    for (const category of categories) {
      const url =
        "https://api.census.gov/data/timeseries/eits/marts?get=cell_value,data_type_code,category_code,seasonally_adj,time" +
        `&time=${yearValue}&category_code=${category}&key=${encodeURIComponent(config.censusApiKey)}`;
      const payload = await getJson(url);
      rows.push(...parseCensusRows(payload).map((row) => ({ ...row, category: row.category || category })));
    }
  }
  return {
    actuals: deriveRetail(rows),
    source: "census",
    sourceUrl: "https://api.census.gov/data/timeseries/eits/marts",
  };
}

async function fetchDol(): Promise<SourceBundle> {
  const url = "https://www.dol.gov/ui/data.pdf";
  const response = await fetch(url, { headers: { "user-agent": USER_AGENT, accept: "application/pdf" }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`DOL claims PDF failed (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const directory = await mkdtemp(join(tmpdir(), "claims-"));
  const pdfPath = join(directory, "data.pdf");
  try {
    await writeFile(pdfPath, bytes);
    const { stdout } = await execFileAsync("pdftotext", ["-layout", pdfPath, "-"], { maxBuffer: 8_000_000 });
    const actuals = parseDolClaims(stdout);
    if (!actuals) throw new Error("DOL claims PDF did not contain the seasonally adjusted initial-claims sentence");
    return { actuals: [actuals], source: "dol", sourceUrl: url };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function fetchIsm(release: string): Promise<SourceBundle> {
  const hub = "https://www.ismworld.org/supply-management-news-and-reports/reports/ism-report-on-business/";
  const html = await getText(hub);
  const wanted = release === "ism_manufacturing" ? "manufacturing" : "services";
  const links = [...html.matchAll(/href="([^"]+)"/g)]
    .map((match) => new URL(match[1], hub).toString())
    .filter((link) => /ismworld\.org/i.test(link) && /report|pmi|rob/i.test(link));
  const candidates = [hub, ...links].slice(0, 8);
  for (const link of candidates) {
    const page = link === hub ? html : await getText(link).catch(() => "");
    const parsed = parseIsmReport(page);
    if (!parsed || parsed.kind !== wanted) continue;
    const period = ismPeriodFromText(page, null);
    if (!period) continue;
    const values: Record<string, number> = {};
    for (const [metric, value] of Object.entries(parsed.metrics)) if (value != null) values[metric] = value;
    return { actuals: [{ period, values }], source: "ism", sourceUrl: link };
  }
  throw new Error("ISM release page did not match the Report On Business parser");
}

export async function fetchCalendars(): Promise<CalendarEntry[]> {
  const entries: CalendarEntry[] = [];
  const tasks: Array<Promise<void>> = [
    getText("https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics")
      .then((ics) => {
        entries.push(...parseIcsCalendar(ics));
      })
      .catch(() => undefined),
    getText("https://www.census.gov/retail/release_schedule.html")
      .then((html) => {
        entries.push(...parseRetailSchedule(html));
      })
      .catch(() => undefined),
    getText("https://www.bls.gov/schedule/news_release/bls.ics")
      .then((ics) => {
        entries.push(...parseBlsIcs(ics));
      })
      .catch(() => undefined),
    getText("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm")
      .then((html) => {
        for (const meeting of parseFomcCalendar(html)) {
          entries.push({
            release: "fomc",
            period: meeting.date,
            date: meeting.date,
            time: "14:00",
            agency: "Federal Reserve",
            estimate: meeting.sep ? "sep" : null,
            sourceUrl: meeting.statementUrl ?? "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
          });
        }
      })
      .catch(() => undefined),
  ];
  await Promise.all(tasks);
  return entries;
}

export async function fetchRecentFomc(): Promise<FomcRecord[]> {
  const html = await getText("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm");
  const meetings = parseFomcCalendar(html).filter((meeting) => meeting.statementUrl);
  const recent = meetings.filter((meeting) => {
    const when = atNewYork(meeting.date, "14:00");
    const age = Date.now() - when.toUTC().toMillis();
    return age >= 0 && age < 1000 * 60 * 60 * 24 * 120;
  });
  const decisions: FomcRecord[] = [];
  for (const meeting of recent.slice(-4)) {
    if (!meeting.statementUrl) continue;
    const statementHtml = await getText(meeting.statementUrl);
    const decision = parseFomcStatement(statementHtml);
    if (!decision) continue;
    let sep = null;
    if (meeting.sep) {
      const sepLink = /href="([^"]*fomcprojtabl[^"]+)"/i.exec(statementHtml)?.[1]
        ?? `https://www.federalreserve.gov/monetarypolicy/fomcprojtabl${meeting.date.replace(/-/g, "")}.htm`;
      const sepHtml = await getText(new URL(sepLink, meeting.statementUrl).toString()).catch(() => "");
      sep = parseSepTable(sepHtml);
    }
    decisions.push({
      meeting_date: meeting.date,
      target_low: decision.targetLow,
      target_high: decision.targetHigh,
      change_bps: decision.changeBps,
      vote_for: decision.voteFor,
      vote_against: decision.voteAgainst,
      dissents: decision.dissents,
      statement_url: meeting.statementUrl,
      sep,
      released_at: atNewYork(meeting.date, "14:00").toUTC().toISO(),
      source_url: meeting.statementUrl,
    });
  }
  return decisions;
}

async function getJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    headers: { "user-agent": USER_AGENT, accept: "application/json", ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`Request failed (${response.status}) for ${redact(url)}`);
  return response.json();
}

async function getText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "text/html,application/pdf,text/calendar,*/*" },
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`Request failed (${response.status}) for ${redact(url)}`);
  return response.text();
}

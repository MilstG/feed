import { execFile } from "node:child_process";
import { fomcMinutesReleaseDate } from "./fed-extra.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AppConfig } from "./config.js";
import { redact } from "./config.js";
import { appRoot } from "./db.js";
import { atNewYork } from "./domain.js";
import { parseBlsNewsRelease, parseFedMonetaryRss } from "./fast-parsers.js";
import { extractFomcStatementText } from "./fomc-diff.js";
import { fetchTextConditional } from "./http-cache.js";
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

const NO_CACHE_HEADERS = {
  "cache-control": "no-cache, no-store, max-age=0",
  pragma: "no-cache",
};

const BLS_SERIES: Record<string, string[]> = {
  cpi: ["CUSR0000SA0", "CUUR0000SA0", "CUSR0000SA0L1E", "CUUR0000SA0L1E"],
  jobs: ["CES0000000001", "LNS14000000", "CES0500000003"],
  ppi: ["WPSFD4", "WPUFD4", "WPSFD49104", "WPUFD49104"],
  jolts: ["JTS000000000000000JOL", "JTS000000000000000HIL", "JTS000000000000000QUL"],
  eci: ["CIS1010000000000Q", "CIS1020000000000Q", "CIU1010000000000A"],
};

export const HISTORY_YEARS = 10;

const BLS_NEWS_SLUGS: Record<string, string> = {
  cpi: "cpi",
  jobs: "empsit",
  ppi: "ppi",
  jolts: "jolts",
  eci: "eci",
};

export const FRED_SERIES: Record<
  string,
  Array<{ metric: string; id: string; transform: "level" | "mom" | "yoy" | "diff"; frequency: "monthly" | "weekly" | "quarterly"; digits?: number; shiftDays?: number }>
> = {
  cpi: [
    { metric: "headline_mm", id: "CPIAUCSL", transform: "mom", frequency: "monthly" },
    { metric: "headline_yy", id: "CPIAUCNS", transform: "yoy", frequency: "monthly" },
    { metric: "core_mm", id: "CPILFESL", transform: "mom", frequency: "monthly" },
    { metric: "core_yy", id: "CPILFENS", transform: "yoy", frequency: "monthly" },
  ],
  jobs: [
    { metric: "nfp", id: "PAYEMS", transform: "diff", frequency: "monthly", digits: 0 },
    { metric: "unemployment", id: "UNRATE", transform: "level", frequency: "monthly", digits: 1 },
    { metric: "ahe_mm", id: "CES0500000003", transform: "mom", frequency: "monthly" },
    { metric: "ahe_yy", id: "CES0500000003", transform: "yoy", frequency: "monthly" },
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
  umich: [
    { metric: "sentiment", id: "UMCSENT", transform: "level", frequency: "monthly", digits: 1 },
    { metric: "inflation_1y", id: "MICH", transform: "level", frequency: "monthly", digits: 1 },
  ],
  durable_goods: [
    { metric: "headline_mm", id: "DGORDER", transform: "mom", frequency: "monthly", digits: 1 },
    { metric: "core_capital_mm", id: "NEWORDER", transform: "mom", frequency: "monthly", digits: 1 },
  ],
  housing_starts: [
    { metric: "starts", id: "HOUST", transform: "level", frequency: "monthly", digits: 0 },
    { metric: "permits", id: "PERMIT", transform: "level", frequency: "monthly", digits: 0 },
    { metric: "starts_mm", id: "HOUST", transform: "mom", frequency: "monthly", digits: 1 },
    { metric: "permits_mm", id: "PERMIT", transform: "mom", frequency: "monthly", digits: 1 },
  ],
  industrial_production: [
    { metric: "ip_mm", id: "INDPRO", transform: "mom", frequency: "monthly", digits: 1 },
    { metric: "manufacturing_mm", id: "IPMAN", transform: "mom", frequency: "monthly", digits: 1 },
    { metric: "capacity_util", id: "TCU", transform: "level", frequency: "monthly", digits: 1 },
  ],
  empire_state: [
    { metric: "headline", id: "GACDISA066MSFRBNY", transform: "level", frequency: "monthly", digits: 1 },
  ],
  philly_fed: [
    { metric: "headline", id: "GACDFSA066MSFRBPHI", transform: "level", frequency: "monthly", digits: 1 },
  ],
};

export interface SourceBundle {
  actuals: Actuals[];
  source: string;
  sourceUrl: string;
  fastPath?: boolean;
  notModified?: boolean;
}

export interface RaceResult {
  bundle: SourceBundle;
  needsReconcile: boolean;
}

const dolCache = { etag: "", lastModified: "" };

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
    case "umich":
    case "durable_goods":
    case "housing_starts":
    case "industrial_production":
    case "empire_state":
    case "philly_fed": {
      const fred = await fetchFredBackup(release, config);
      if (!fred) throw new Error(`FRED_API_KEY is required for ${release}`);
      return fred;
    }
    default:
      throw new Error(`No primary source for ${release}`);
  }
}

export async function fetchBlsNewsRelease(release: string): Promise<SourceBundle | null> {
  const slug = BLS_NEWS_SLUGS[release];
  if (!slug) return null;
  const url = `https://www.bls.gov/news.release/${slug}.nr0.htm`;
  const fetched = await fetchTextConditional(
    url,
    {
      "user-agent": USER_AGENT,
      accept: "text/html,*/*",
      ...NO_CACHE_HEADERS,
    },
    10_000,
  );
  if (fetched.notModified || !fetched.text) return null;
  const actuals = parseBlsNewsRelease(release, fetched.text);
  if (!actuals) return null;
  return {
    actuals: [actuals],
    source: "bls-news",
    sourceUrl: url,
    fastPath: true,
  };
}

const FRED_PRIMARY_RELEASES = new Set([
  "umich",
  "durable_goods",
  "housing_starts",
  "industrial_production",
  "empire_state",
  "philly_fed",
]);

/**
 * Races all available sources for a release concurrently and resolves as soon as
 * the FIRST source returns a bundle containing `targetPeriod`.
 */
export async function raceReleaseForPeriod(
  release: string,
  targetPeriod: string,
  config: AppConfig,
): Promise<RaceResult | null> {
  const racers: Array<() => Promise<SourceBundle | null>> = [];

  if (BLS_NEWS_SLUGS[release]) {
    racers.push(() => fetchBlsNewsRelease(release));
  }
  racers.push(() => fetchPrimary(release, config));
  if (FRED_SERIES[release] && config.fredApiKey && !FRED_PRIMARY_RELEASES.has(release)) {
    racers.push(() => fetchFredBackup(release, config));
  }

  return new Promise<RaceResult | null>((resolve, reject) => {
    let settled = false;
    let remaining = racers.length;
    let anySucceeded = false;
    let lastError: unknown = null;

    if (remaining === 0) {
      resolve(null);
      return;
    }

    for (const run of racers) {
      run()
        .then((bundle) => {
          if (settled) return;
          anySucceeded = true;
          if (bundle && bundle.actuals.some((row) => row.period === targetPeriod)) {
            settled = true;
            resolve({ bundle, needsReconcile: bundle.fastPath === true });
            return;
          }
          remaining -= 1;
          if (remaining === 0) {
            settled = true;
            resolve(null);
          }
        })
        .catch((error: unknown) => {
          if (settled) return;
          lastError = error;
          remaining -= 1;
          if (remaining === 0) {
            settled = true;
            if (!anySucceeded && lastError) reject(lastError);
            else resolve(null);
          }
        });
    }
  });
}

export async function fetchFredBackup(release: string, config: AppConfig): Promise<SourceBundle | null> {
  const specs = FRED_SERIES[release];
  if (!specs || !config.fredApiKey) return null;
  const start = `${new Date().getFullYear() - HISTORY_YEARS - 2}-01-01`;
  const series = new Map<string, FredPoint[]>();
  await Promise.all(
    [...new Set(specs.map((spec) => spec.id))].map(async (id) => {
      const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${id}&api_key=${encodeURIComponent(config.fredApiKey)}&file_type=json&sort_order=asc&observation_start=${start}`;
      series.set(id, parseFredObservations(await getJson(url, undefined, true)));
    }),
  );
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
  const payload = await getJson(
    "https://api.bls.gov/publicAPI/v2/timeseries/data/",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    true,
  );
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
  const results = await Promise.all(
    tables.map(async (table) => {
      const frequency = table === "T10101" || table === "T20307" ? "Q" : "M";
      const url =
        `https://apps.bea.gov/api/data/?UserID=${encodeURIComponent(config.beaApiKey)}` +
        `&method=GetData&DataSetName=NIPA&TableName=${table}&Frequency=${frequency}&Year=${years}&ResultFormat=JSON`;
      const payload = await getJson(url, undefined, true);
      return parseBeaResponse(payload);
    }),
  );
  const derived = deriveBea(results.flat());
  return {
    actuals: release === "pce" ? derived.pce : derived.gdp,
    source: "bea",
    sourceUrl: "https://apps.bea.gov/api/data/",
  };
}

const QUARTER_ORDINAL: Record<string, string> = {
  Q1: "(?:1st|first)",
  Q2: "(?:2nd|second)",
  Q3: "(?:3rd|third)",
  Q4: "(?:4th|fourth)",
};

export function hasBeaGdpEstimateInRss(xml: string, period: string, estimate: string): boolean {
  const match = /^(\d{4})-(Q[1-4])$/.exec(period);
  if (!match) return false;
  const year = match[1];
  const ordinal = QUARTER_ORDINAL[match[2]];
  if (!ordinal) return false;
  const estPattern = new RegExp(`\\b${estimate}\\b`, "i");
  const periodPattern = new RegExp(`${ordinal}\\s+quarter(?:\\s+and\\s+year)?\\s+${year}`, "i");
  for (const item of xml.split(/<item[\s>]/i).slice(1)) {
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(item)?.[1] ?? "";
    if (!/\bgdp\b|gross domestic product/i.test(title)) continue;
    if (/by state|by county/i.test(title) && !/third estimate/i.test(title)) continue;
    if (estPattern.test(title) && periodPattern.test(title)) return true;
  }
  return false;
}

export async function isBeaGdpEstimatePublished(period: string, estimate: string): Promise<boolean | null> {
  try {
    const xml = await getText("https://apps.bea.gov/rss/rss.xml", true);
    return hasBeaGdpEstimateInRss(xml, period, estimate);
  } catch {
    return null;
  }
}

async function fetchCensus(config: AppConfig): Promise<SourceBundle> {
  if (!config.censusApiKey) throw new Error("CENSUS_API_KEY is not set");
  const year = new Date().getFullYear();
  const categories = ["44X72", "441", "444", "447", "722"];
  const queries: Array<{ yearValue: number; category: string }> = [];
  for (const yearValue of [year - 1, year]) {
    for (const category of categories) queries.push({ yearValue, category });
  }
  const chunks = await Promise.all(
    queries.map(async ({ yearValue, category }) => {
      const url =
        "https://api.census.gov/data/timeseries/eits/marts?get=cell_value,data_type_code,category_code,seasonally_adj,time" +
        `&time=${yearValue}&category_code=${category}&key=${encodeURIComponent(config.censusApiKey)}`;
      const payload = await getJson(url, undefined, true);
      return parseCensusRows(payload).map((row) => ({ ...row, category: row.category || category }));
    }),
  );
  return {
    actuals: deriveRetail(chunks.flat()),
    source: "census",
    sourceUrl: "https://api.census.gov/data/timeseries/eits/marts",
  };
}

async function fetchDol(): Promise<SourceBundle> {
  const url = "https://www.dol.gov/ui/data.pdf";
  const headers: Record<string, string> = {
    "user-agent": USER_AGENT,
    accept: "application/pdf",
    ...NO_CACHE_HEADERS,
  };
  if (dolCache.etag) headers["if-none-match"] = dolCache.etag;
  if (dolCache.lastModified) headers["if-modified-since"] = dolCache.lastModified;

  const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (response.status === 304) {
    await response.body?.cancel();
    return { actuals: [], source: "dol", sourceUrl: url, notModified: true };
  }
  if (!response.ok) throw new Error(`DOL claims PDF failed (${response.status})`);

  const etag = response.headers.get("etag");
  const lastModified = response.headers.get("last-modified");
  if (etag) dolCache.etag = etag;
  if (lastModified) dolCache.lastModified = lastModified;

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
  const wanted = release === "ism_manufacturing" ? "manufacturing" : "services";

  // 1. Primary: Official ISM press releases on PR Newswire (no CAPTCHA, structured AT A GLANCE tables)
  const prnBundle = await fetchIsmFromPrNewswire(wanted).catch(() => null);
  if (prnBundle) return prnBundle;

  // 2. Fallback: ismworld.org Report On Business hub
  const hub = "https://www.ismworld.org/supply-management-news-and-reports/reports/ism-report-on-business/";
  const html = await getText(hub, true);
  const links = [...html.matchAll(/href="([^"]+)"/g)]
    .map((match) => new URL(match[1], hub).toString())
    .filter((link) => /ismworld\.org/i.test(link) && /report|pmi|rob/i.test(link));
  const candidates = [...new Set([hub, ...links])].slice(0, 8);
  const pages = await Promise.all(
    candidates.map(async (link) => ({
      link,
      page: link === hub ? html : await getText(link, true).catch(() => ""),
    })),
  );
  for (const { link, page } of pages) {
    if (!page) continue;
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

async function fetchIsmFromPrNewswire(wanted: "manufacturing" | "services"): Promise<SourceBundle | null> {
  const newsroom = "https://www.prnewswire.com/news/institute-for-supply-management/";
  const html = await getText(newsroom, true);
  const pattern =
    wanted === "manufacturing"
      ? /href="((?:https?:\/\/www\.prnewswire\.com)?\/news-releases\/[^"]*manufacturing-pmi[^"]*\.html)"/gi
      : /href="((?:https?:\/\/www\.prnewswire\.com)?\/news-releases\/[^"]*services-pmi[^"]*\.html)"/gi;
  const links = [...new Set([...html.matchAll(pattern)].map((m) => new URL(m[1], newsroom).toString()))].slice(0, 3);
  if (!links.length) return null;

  const pages = await Promise.all(
    links.map(async (link) => ({
      link,
      page: await getText(link, true).catch(() => ""),
    })),
  );

  const actuals: Actuals[] = [];
  const seenPeriods = new Set<string>();

  for (const { link, page } of pages) {
    if (!page) continue;
    const parsed = parseIsmReport(page);
    if (!parsed || parsed.kind !== wanted) continue;
    const period = ismPeriodFromText(page, null);
    if (!period || seenPeriods.has(period)) continue;
    const values: Record<string, number> = {};
    for (const [metric, value] of Object.entries(parsed.metrics)) if (value != null) values[metric] = value;
    if (!Object.keys(values).length) continue;
    seenPeriods.add(period);
    actuals.push({ period, values, sourceUrl: link });
  }

  if (!actuals.length) return null;
  actuals.sort((a, b) => a.period.localeCompare(b.period));
  const primaryUrl = actuals.at(-1)?.sourceUrl ?? links[0];
  return { actuals, source: "ism-prnewswire", sourceUrl: primaryUrl };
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
          const minutesDate = fomcMinutesReleaseDate(meeting.date);
          entries.push({
            release: "fomc_minutes",
            period: meeting.date,
            date: minutesDate,
            time: "14:00",
            agency: "Federal Reserve",
            estimate: null,
            sourceUrl: `https://www.federalreserve.gov/monetarypolicy/fomcminutes${meeting.date.replace(/-/g, "")}.htm`,
          });
        }
      })
      .catch(() => undefined),
  ];
  await Promise.all(tasks);
  return entries;
}

/**
 * Direct FOMC Sniper: hits deterministic statement & SEP URLs + Fed monetary RSS
 * in parallel with no-cache headers, bypassing the slow fomccalendars.htm index page.
 */
export async function fetchFomcDirect(meetingDate: string, isSep: boolean): Promise<FomcRecord | null> {
  const compact = meetingDate.replace(/-/g, "");
  const directStatementUrl = `https://www.federalreserve.gov/newsevents/pressreleases/monetary${compact}a.htm`;
  const directSepUrl = `https://www.federalreserve.gov/monetarypolicy/fomcprojtabl${compact}.htm`;
  const rssUrl = "https://www.federalreserve.gov/feeds/press_monetary.xml";

  // Fetch deterministic statement URL, SEP URL (if projection meeting), and RSS in parallel
  const [directHtml, rssXml, directSepHtml] = await Promise.all([
    getText(directStatementUrl, true, 8_000).catch(() => null),
    getText(rssUrl, true, 8_000).catch(() => null),
    isSep ? getText(directSepUrl, true, 8_000).catch(() => null) : Promise.resolve(null),
  ]);

  let statementHtml = directHtml;
  let statementUrl = directStatementUrl;

  // Fallback to RSS link if the Fed used a different suffix (e.g., monetaryYYYYMMDDb.htm)
  if (!statementHtml && rssXml) {
    const rssItem = parseFedMonetaryRss(rssXml).find((item) => item.date === meetingDate);
    if (rssItem && rssItem.url !== directStatementUrl) {
      statementHtml = await getText(rssItem.url, true, 8_000).catch(() => null);
      if (statementHtml) statementUrl = rssItem.url;
    }
  }

  if (!statementHtml) return null;
  const decision = parseFomcStatement(statementHtml);
  if (!decision) return null;

  let sep = directSepHtml ? parseSepTable(directSepHtml) : null;
  if (isSep && !sep) {
    const sepLink = /href="([^"]*fomcprojtabl[^"]+)"/i.exec(statementHtml)?.[1];
    if (sepLink) {
      const resolvedSepUrl = new URL(sepLink, statementUrl).toString();
      if (resolvedSepUrl !== directSepUrl) {
        const sepHtml = await getText(resolvedSepUrl, true, 8_000).catch(() => "");
        sep = parseSepTable(sepHtml);
      }
    }
  }

  const capturedAt = new Date().toISOString();
  const scheduledMs = atNewYork(meetingDate, "14:00").toUTC().toMillis();
  const lagMs = Math.max(0, Math.round(Date.parse(capturedAt) - scheduledMs));

  return {
    meeting_date: meetingDate,
    target_low: decision.targetLow,
    target_high: decision.targetHigh,
    change_bps: decision.changeBps,
    vote_for: decision.voteFor,
    vote_against: decision.voteAgainst,
    dissents: decision.dissents,
    statement_url: statementUrl,
    statement_text: extractFomcStatementText(statementHtml),
    sep,
    released_at: atNewYork(meetingDate, "14:00").toUTC().toISO(),
    captured_at: capturedAt,
    lag_ms: lagMs,
    source_url: statementUrl,
  };
}

export async function fetchRecentFomc(): Promise<FomcRecord[]> {
  const html = await getText("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm");
  const meetings = parseFomcCalendar(html).filter((meeting) => meeting.statementUrl);
  const recent = meetings.filter((meeting) => {
    const when = atNewYork(meeting.date, "14:00");
    const age = Date.now() - when.toUTC().toMillis();
    return age >= 0 && age < 1000 * 60 * 60 * 24 * 120;
  });
  const results = await Promise.all(
    recent.slice(-4).map(async (meeting): Promise<FomcRecord | null> => {
      if (!meeting.statementUrl) return null;
      const statementHtml = await getText(meeting.statementUrl).catch(() => "");
      if (!statementHtml) return null;
      const decision = parseFomcStatement(statementHtml);
      if (!decision) return null;
      let sep = null;
      if (meeting.sep) {
        const sepLink =
          /href="([^"]*fomcprojtabl[^"]+)"/i.exec(statementHtml)?.[1] ??
          `https://www.federalreserve.gov/monetarypolicy/fomcprojtabl${meeting.date.replace(/-/g, "")}.htm`;
        const sepHtml = await getText(new URL(sepLink, meeting.statementUrl).toString()).catch(() => "");
        sep = parseSepTable(sepHtml);
      }
      return {
        meeting_date: meeting.date,
        target_low: decision.targetLow,
        target_high: decision.targetHigh,
        change_bps: decision.changeBps,
        vote_for: decision.voteFor,
        vote_against: decision.voteAgainst,
        dissents: decision.dissents,
        statement_url: meeting.statementUrl,
        statement_text: extractFomcStatementText(statementHtml),
        sep,
        released_at: atNewYork(meeting.date, "14:00").toUTC().toISO(),
        source_url: meeting.statementUrl,
      };
    }),
  );
  return results.filter((item): item is FomcRecord => item !== null);
}

async function getJson(url: string, init?: RequestInit, noCache = false): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    headers: {
      "user-agent": USER_AGENT,
      accept: "application/json",
      ...(noCache ? NO_CACHE_HEADERS : {}),
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Request failed (${response.status}) for ${redact(url)}`);
  return response.json();
}

async function getText(url: string, noCache = false, timeoutMs = 20_000): Promise<string> {
  const response = await fetch(url, {
    headers: {
      "user-agent": USER_AGENT,
      accept: "text/html,application/xml,application/pdf,text/calendar,*/*",
      ...(noCache ? NO_CACHE_HEADERS : {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Request failed (${response.status}) for ${redact(url)}`);
  return response.text();
}

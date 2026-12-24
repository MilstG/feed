import type { ConsensusPoint } from "./consensus.js";
import { roundTo } from "./domain.js";

const USER_AGENT = "us-macro-feed/1.0 (personal research feed; contact via repository owner)";

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const ORDINAL_QUARTERS: Record<string, string> = {
  first: "Q1",
  "1st": "Q1",
  second: "Q2",
  "2nd": "Q2",
  third: "Q3",
  "3rd": "Q3",
  fourth: "Q4",
  "4th": "Q4",
};

function cleanCell(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseMonthPeriod(raw: string): string | null {
  const iso = /^(20\d{2})-(\d{2})$/.exec(raw.trim());
  if (iso) return `${iso[1]}-${iso[2]}`;
  const named = /(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})/i.exec(raw);
  if (!named) return null;
  const idx = MONTHS.indexOf(named[1].toLowerCase());
  if (idx < 0) return null;
  return `${named[2]}-${String(idx + 1).padStart(2, "0")}`;
}

function parsePercent(raw: string): number | null {
  const match = /-?\d+(?:\.\d+)?/.exec(raw.replace(/,/g, ""));
  if (!match) return null;
  const val = Number(match[0]);
  return Number.isFinite(val) ? roundTo(val, 2) : null;
}

/**
 * Parses Cleveland Fed Inflation Nowcasting HTML tables for Month-over-Month
 * and Year-over-Year CPI, Core CPI, PCE, and Core PCE nowcasts.
 */
export function parseClevelandFedNowcast(html: string): ConsensusPoint[] {
  const points: ConsensusPoint[] = [];

  for (const match of html.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const table = match[0];
    const tablePos = match.index ?? 0;
    const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((m) =>
      [...m[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => cleanCell(c[1])),
    );
    const headerIdx = rows.findIndex(
      (r) => r.some((c) => /^cpi$/i.test(c)) && r.some((c) => /^core cpi$/i.test(c)) && r.some((c) => /^pce$/i.test(c)),
    );
    if (headerIdx < 0) continue;

    const header = rows[headerIdx].map((c) => c.toLowerCase());
    const cpiCol = header.findIndex((c) => c === "cpi");
    const coreCpiCol = header.findIndex((c) => c === "core cpi");
    const pceCol = header.findIndex((c) => c === "pce");
    const corePceCol = header.findIndex((c) => c === "core pce");

    // Detect whether this table is MoM or YoY by checking <caption> inside the table first,
    // then falling back to preceding heading/context before <table>.
    const captionMatch = /<caption[^>]*>([\s\S]*?)<\/caption>/i.exec(table);
    const caption = captionMatch ? cleanCell(captionMatch[1]).toLowerCase() : "";
    const contextBefore = html.slice(Math.max(0, tablePos - 500), tablePos).toLowerCase();
    const labelText = caption || contextBefore;
    if (/quarterly|annualized/.test(labelText) || header[0] === "quarter") continue;
    const isYoy = /year-over-year|12-month|y\/y|yoy/.test(labelText);
    const isMom = /month-over-month|1-month|m\/m|mom/.test(labelText);
    if (!isYoy && !isMom) continue;
    const suffix = isYoy ? "yy" : "mm";

    for (const row of rows.slice(headerIdx + 1)) {
      if (row.length < 3) continue;
      const period = parseMonthPeriod(row[0] ?? "");
      if (!period) continue;

      const add = (col: number, release: string, metric: string) => {
        if (col < 0 || col >= row.length) return;
        const val = parsePercent(row[col]);
        if (val == null) return;
        points.push({ release, period, metric, consensus: val });
      };

      add(cpiCol, "cpi", `headline_${suffix}`);
      add(coreCpiCol, "cpi", `core_${suffix}`);
      add(pceCol, "pce", `headline_${suffix}`);
      add(corePceCol, "pce", `core_${suffix}`);
    }
  }

  return points;
}

/**
 * Parses Atlanta Fed GDPNow HTML for the latest current-quarter real GDP
 * growth estimate (seasonally adjusted annual rate).
 */
export function parseAtlantaFedGdpNow(html: string): ConsensusPoint[] {
  const altTexts = [...html.matchAll(/\balt="([^"]*)"/gi)].map((m) => m[1]).join(" ");
  const bodyText = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const text = `${bodyText} ${altTexts}`
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Pattern 1: "The GDPNow model estimate for real GDP growth (seasonally adjusted annual rate) in the fourth quarter of 2026 is 3.2 percent"
  const sentence =
    /GDPNow model estimate for real GDP growth[^.]{0,120}?(first|1st|second|2nd|third|3rd|fourth|4th)\s+quarter\s+of\s+(20\d{2})\s+is\s+(-?\d+(?:\.\d+)?)\s+percent/i.exec(
      text,
    );
  if (sentence) {
    const q = ORDINAL_QUARTERS[sentence[1].toLowerCase()];
    const value = Number(sentence[3]);
    if (q && Number.isFinite(value)) {
      return [{ release: "gdp", period: `${sentence[2]}-${q}`, metric: "real_qq_saar", consensus: roundTo(value, 1) }];
    }
  }

  // Pattern 2: "Latest estimate: 3.2 percent ... Q4 2026" or "2026:Q4"
  const compact =
    /Latest estimate:\s*(-?\d+(?:\.\d+)?)\s+percent[\s\S]{0,160}?(?:Q([1-4])\s+(20\d{2})|(20\d{2}):?Q([1-4]))/i.exec(text);
  if (compact) {
    const value = Number(compact[1]);
    const q = compact[2] ?? compact[5];
    const year = compact[3] ?? compact[4];
    if (q && year && Number.isFinite(value)) {
      return [{ release: "gdp", period: `${year}-Q${q}`, metric: "real_qq_saar", consensus: roundTo(value, 1) }];
    }
  }

  return [];
}

/**
 * Parses NY Fed Staff Nowcast HTML/JSON text for current-quarter GDP growth (SAAR).
 */
export function parseNyFedGdpNowcast(html: string): ConsensusPoint[] {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Pattern 1: "2026:Q4 ... stands at 2.1%" or "Nowcast for 2026:Q4 is 2.1%"
  const patterns = [
    /(20\d{2}):?\s*Q([1-4])[^.]{0,100}?(?:stands at|nowcast(?:\s+is)?|estimate(?:\s+is)?|at)\s*(-?\d+(?:\.\d+)?)\s*(?:%|percent)/i,
    /(?:Nowcast|GDP growth)[^.]{0,100}?(?:Q([1-4])\s+(20\d{2})|(20\d{2}):?Q([1-4]))[^.]{0,80}?(-?\d+(?:\.\d+)?)\s*(?:%|percent)/i,
  ];

  const m1 = patterns[0].exec(text);
  if (m1) {
    const val = Number(m1[3]);
    if (Number.isFinite(val)) {
      return [{ release: "gdp", period: `${m1[1]}-Q${m1[2]}`, metric: "real_qq_saar", consensus: roundTo(val, 1) }];
    }
  }

  const m2 = patterns[1].exec(text);
  if (m2) {
    const q = m2[1] ?? m2[4];
    const year = m2[2] ?? m2[3];
    const val = Number(m2[5]);
    if (q && year && Number.isFinite(val)) {
      return [{ release: "gdp", period: `${year}-Q${q}`, metric: "real_qq_saar", consensus: roundTo(val, 1) }];
    }
  }

  return [];
}

/**
 * Blends multiple nowcast sources for the same (release, period, metric) by averaging them.
 */
export function blendNowcastPoints(points: ConsensusPoint[]): ConsensusPoint[] {
  const grouped = new Map<string, { release: string; period: string; metric: string; values: number[] }>();
  for (const pt of points) {
    const key = `${pt.release}:${pt.period}:${pt.metric}`;
    const entry = grouped.get(key) ?? { release: pt.release, period: pt.period, metric: pt.metric, values: [] };
    entry.values.push(pt.consensus);
    grouped.set(key, entry);
  }
  return [...grouped.values()].map((entry) => ({
    release: entry.release,
    period: entry.period,
    metric: entry.metric,
    consensus: roundTo(entry.values.reduce((a, b) => a + b, 0) / entry.values.length, 2),
  }));
}

export async function fetchNowcastConsensus(fetchImpl: typeof fetch = fetch): Promise<ConsensusPoint[]> {
  const [cleveland, atlanta, nyfed] = await Promise.allSettled([
    fetchImpl("https://www.clevelandfed.org/indicators-and-data/inflation-nowcasting", {
      headers: { "user-agent": USER_AGENT, accept: "text/html" },
      signal: AbortSignal.timeout(15_000),
    }).then(async (res) => (res.ok ? parseClevelandFedNowcast(await res.text()) : [])),
    fetchImpl("https://www.atlantafed.org/cqer/research/gdpnow", {
      headers: { "user-agent": USER_AGENT, accept: "text/html" },
      signal: AbortSignal.timeout(15_000),
    }).then(async (res) => (res.ok ? parseAtlantaFedGdpNow(await res.text()) : [])),
    fetchImpl("https://www.newyorkfed.org/research/policy/nowcast", {
      headers: { "user-agent": USER_AGENT, accept: "text/html" },
      signal: AbortSignal.timeout(15_000),
    }).then(async (res) => (res.ok ? parseNyFedGdpNowcast(await res.text()) : [])),
  ]);

  const points: ConsensusPoint[] = [];
  if (cleveland.status === "fulfilled") points.push(...cleveland.value);
  if (atlanta.status === "fulfilled") points.push(...atlanta.value);
  if (nyfed.status === "fulfilled") points.push(...nyfed.value);
  return blendNowcastPoints(points);
}

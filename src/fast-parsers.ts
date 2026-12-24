import type { Actuals } from "./parsers.js";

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

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#x27;|&rsquo;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function monthToPeriod(monthName: string, year: string): string | null {
  const idx = MONTHS.indexOf(monthName.toLowerCase());
  if (idx < 0) return null;
  return `${year}-${String(idx + 1).padStart(2, "0")}`;
}

function signedChange(verb: string, rawNum: string): number | null {
  if (/unchanged/i.test(verb)) return 0;
  const cleaned = rawNum.replace(/,/g, "").trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  if (/declined|decreased|fell|dropped|edged down|dipped|down/i.test(verb)) return -Math.abs(n);
  return Math.abs(n);
}

/**
 * Fast-path parsers for official BLS news release HTML pages (*.nr0.htm).
 * These pages update right at 8:30am / 10:00am ET, often 30s-5m ahead of the
 * BLS Public Data v2 timeseries API. Returns null if the expected lead
 * sentences are not present so callers fall back cleanly to the structured API.
 */
export function parseBlsNewsRelease(release: string, html: string): Actuals | null {
  const text = stripHtml(html);
  switch (release) {
    case "cpi":
      return parseCpiRelease(text);
    case "jobs":
      return parseJobsRelease(text);
    case "ppi":
      return parsePpiRelease(text);
    case "jolts":
      return parseJoltsRelease(text);
    case "eci":
      return parseEciRelease(text);
    default:
      return null;
  }
}

function parseCpiRelease(text: string): Actuals | null {
  const periodMatch =
    /Consumer Price Index\s*[–—\-\uFFFD]\s*(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})/i.exec(
      text,
    );
  if (!periodMatch) return null;
  const period = monthToPeriod(periodMatch[1], periodMatch[2]);
  if (!period) return null;

  const values: Record<string, number> = {};

  // Headline m/m: "increased 0.3 percent on a seasonally adjusted basis" or "was unchanged"
  const headMm =
    /Consumer Price Index for All Urban Consumers \(CPI-U\)\s+(increased|rose|declined|decreased|fell|was unchanged)(?:\s+([0-9.]+)\s+percent)?\s+(?:in\s+[A-Za-z]+\s+)?on a seasonally adjusted basis/i.exec(
      text,
    );
  if (headMm) {
    const val = /unchanged/i.test(headMm[1]) ? 0 : signedChange(headMm[1], headMm[2] ?? "");
    if (val != null) values.headline_mm = val;
  }

  // Headline y/y: "Over the last 12 months, the all items index increased 2.7 percent before seasonal adjustment"
  const headYy =
    /Over the last 12 months,?\s+the all items index\s+(increased|rose|declined|decreased|fell|was unchanged)(?:\s+([0-9.]+)\s+percent)?/i.exec(
      text,
    );
  if (headYy) {
    const val = /unchanged/i.test(headYy[1]) ? 0 : signedChange(headYy[1], headYy[2] ?? "");
    if (val != null) values.headline_yy = val;
  }

  // Core m/m: "The index for all items less food and energy rose 0.3 percent in November"
  const coreMm =
    /(?:The\s+)?index for all items less food and energy\s+(increased|rose|declined|decreased|fell|was unchanged)(?:\s+([0-9.]+)\s+percent)?\s+in\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)/i.exec(
      text,
    );
  if (coreMm) {
    const val = /unchanged/i.test(coreMm[1]) ? 0 : signedChange(coreMm[1], coreMm[2] ?? "");
    if (val != null) values.core_mm = val;
  }

  // Core y/y: "The index for all items less food and energy rose 3.3 percent over the last 12 months"
  const coreYy =
    /(?:The\s+)?all items less food and energy index\s+(increased|rose|declined|decreased|fell|was unchanged)(?:\s+([0-9.]+)\s+percent)?\s+over the (?:last|past) 12 months/i.exec(
      text,
    ) ??
    /index for all items less food and energy\s+(increased|rose|declined|decreased|fell|was unchanged)(?:\s+([0-9.]+)\s+percent)?\s+over the (?:last|past) 12 months/i.exec(
      text,
    );
  if (coreYy) {
    const val = /unchanged/i.test(coreYy[1]) ? 0 : signedChange(coreYy[1], coreYy[2] ?? "");
    if (val != null) values.core_yy = val;
  }

  if (values.headline_mm == null && values.core_mm == null) return null;
  return { period, values };
}

function parseJobsRelease(text: string): Actuals | null {
  const periodMatch =
    /Employment Situation\s*[–—\-\uFFFD]\s*(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})/i.exec(
      text,
    );
  if (!periodMatch) return null;
  const period = monthToPeriod(periodMatch[1], periodMatch[2]);
  if (!period) return null;

  const values: Record<string, number> = {};

  // NFP: "Total nonfarm payroll employment increased by 227,000 in November"
  // or "changed little (+12,000)" / "was essentially unchanged in November (-6,000)"
  const nfpChange = /Total nonfarm payroll employment\s+(increased|rose|declined|decreased|fell)\s+by\s+([0-9,]+)/i.exec(text);
  const nfpFlat =
    /Total nonfarm payroll employment\s+(?:was\s+)?(?:essentially\s+unchanged|little\s+changed|changed\s+little|edged\s+(?:up|down))(?:\s+in\s+[A-Za-z]+)?\s*\(([+-]?[0-9,]+)\)/i.exec(
      text,
    );
  if (nfpChange) {
    const raw = signedChange(nfpChange[1], nfpChange[2]);
    if (raw != null) values.nfp = Math.round(raw / 1000);
  } else if (nfpFlat) {
    const raw = Number(nfpFlat[1].replace(/,/g, ""));
    if (Number.isFinite(raw)) values.nfp = Math.round(raw / 1000);
  }

  // Unemployment rate: "unemployment rate changed little at 4.2 percent" or "rose to 4.2 percent" or "was 4.2 percent"
  const unempMatch =
    /unemployment rate\s+(?:changed little at|was unchanged at|remained at|was|rose to|increased to|edged up to|declined to|decreased to|fell to|edged down to)\s+([0-9.]+)\s+percent/i.exec(
      text,
    );
  if (unempMatch) {
    const u = Number(unempMatch[1]);
    if (Number.isFinite(u)) values.unemployment = u;
  }

  // Average hourly earnings m/m & y/y (handles both "$0.08, or 0.2 percent" and "8 cents, or 0.2 percent")
  const aheMm =
    /average hourly earnings for all employees on private nonfarm payrolls\s+(increased|rose|declined|decreased|fell|edged up|edged down|was unchanged)(?:\s+by\s+(?:\$[0-9.]+|[0-9.]+\s+cents?),?\s+or\s+([0-9.]+)\s+percent)?/i.exec(
      text,
    );
  if (aheMm) {
    const val = /unchanged/i.test(aheMm[1]) ? 0 : signedChange(aheMm[1], aheMm[2] ?? "");
    if (val != null) values.ahe_mm = val;
  }

  const aheYy =
    /Over the past 12 months,?\s+average hourly earnings have\s+(increased|risen|declined|decreased|fallen)\s+by\s+([0-9.]+)\s+percent/i.exec(
      text,
    );
  if (aheYy) {
    const val = signedChange(aheYy[1], aheYy[2]);
    if (val != null) values.ahe_yy = val;
  }

  if (values.nfp == null && values.unemployment == null) return null;
  return { period, values };
}

function parsePpiRelease(text: string): Actuals | null {
  const periodMatch =
    /Producer Price Indexes?\s*[–—\-\uFFFD]\s*(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})/i.exec(
      text,
    );
  if (!periodMatch) return null;
  const period = monthToPeriod(periodMatch[1], periodMatch[2]);
  if (!period) return null;

  const values: Record<string, number> = {};

  const fdMm =
    /Producer Price Index for final demand\s+(increased|rose|advanced|declined|decreased|fell|was unchanged)(?:\s+([0-9.]+)\s+percent)?\s+in\s+[A-Za-z]+,?\s+seasonally adjusted/i.exec(
      text,
    );
  if (fdMm) {
    const val = /unchanged/i.test(fdMm[1]) ? 0 : signedChange(fdMm[1], fdMm[2] ?? "");
    if (val != null) values.final_demand_mm = val;
  }

  const fdYy =
    /On an unadjusted basis,?\s+the index for final demand\s+(increased|rose|advanced|declined|decreased|fell|was unchanged)(?:\s+([0-9.]+)\s+percent)?\s+for the 12 months ended/i.exec(
      text,
    );
  if (fdYy) {
    const val = /unchanged/i.test(fdYy[1]) ? 0 : signedChange(fdYy[1], fdYy[2] ?? "");
    if (val != null) values.final_demand_yy = val;
  }

  const coreMm =
    /index for final demand less foods and energy\s+(increased|rose|advanced|declined|decreased|fell|was unchanged)(?:\s+([0-9.]+)\s+percent)?\s+in\s+[A-Za-z]+/i.exec(
      text,
    );
  if (coreMm) {
    const val = /unchanged/i.test(coreMm[1]) ? 0 : signedChange(coreMm[1], coreMm[2] ?? "");
    if (val != null) values.core_mm = val;
  }

  if (values.final_demand_mm == null && values.final_demand_yy == null) return null;
  return { period, values };
}

function parseJoltsRelease(text: string): Actuals | null {
  const periodMatch =
    /Job Openings and Labor Turnover\s*[–—\-\uFFFD]\s*(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})/i.exec(
      text,
    );
  if (!periodMatch) return null;
  const period = monthToPeriod(periodMatch[1], periodMatch[2]);
  if (!period) return null;

  const values: Record<string, number> = {};
  const openings = /number of job openings\s+(?:was little changed|changed little|increased|decreased|rose|fell|edged up|edged down|stood)\s+(?:at|to)\s+([0-9.]+)\s+million/i.exec(text);
  if (openings) values.openings = Math.round(Number(openings[1]) * 1000);

  const hires =
    /(?:number of hires|Hires(?:\s+and\s+total\s+separations)?)\s+(?:was little changed|changed little|increased|decreased|rose|fell|edged up|edged down|stood)\s+(?:at|to)\s+([0-9.]+)\s+million/i.exec(
      text,
    );
  if (hires) values.hires = Math.round(Number(hires[1]) * 1000);

  const quits =
    /number of quits\s+(?:was little changed|changed little|increased|decreased|rose|fell|edged up|edged down|stood)\s+(?:at|to)\s+([0-9.]+)\s+million/i.exec(text) ??
    /\bquits\s*\(([0-9.]+)\s+million\)/i.exec(text);
  if (quits) values.quits = Math.round(Number(quits[1]) * 1000);

  if (values.openings == null) return null;
  return { period, values };
}

function parseEciRelease(text: string): Actuals | null {
  const periodMatch =
    /Employment Cost Index\s*[–—\-\uFFFD]\s*(March|June|September|December)\s+(20\d{2})/i.exec(text);
  if (!periodMatch) return null;
  const qMap: Record<string, string> = { march: "Q1", june: "Q2", september: "Q3", december: "Q4" };
  const q = qMap[periodMatch[1].toLowerCase()];
  if (!q) return null;
  const period = `${periodMatch[2]}-${q}`;

  const values: Record<string, number> = {};
  const totalQq =
    /Compensation costs for civilian workers\s+(increased|rose|declined|decreased)\s+([0-9.]+)\s+percent,?\s+seasonally adjusted/i.exec(text);
  if (totalQq) {
    const val = signedChange(totalQq[1], totalQq[2]);
    if (val != null) values.total_comp_qq = val;
  }
  const wagesQq = /Wages and salaries\s+(increased|rose|declined|decreased)\s+([0-9.]+)\s+percent/i.exec(text);
  if (wagesQq) {
    const val = signedChange(wagesQq[1], wagesQq[2]);
    if (val != null) values.wages_qq = val;
  }
  const totalYy =
    /for the 12-month period ending in\s+[A-Za-z]+\s+20\d{2},?\s+compensation costs for civilian workers\s+(increased|rose|declined|decreased)\s+([0-9.]+)\s+percent/i.exec(
      text,
    ) ??
    /Compensation costs for civilian workers\s+(increased|rose|declined|decreased)\s+([0-9.]+)\s+percent,?\s+not seasonally adjusted,?\s+for the 12-month period ending in/i.exec(
      text,
    );
  if (totalYy) {
    const val = signedChange(totalYy[1], totalYy[2]);
    if (val != null) values.total_comp_yy = val;
  }

  if (values.total_comp_qq == null) return null;
  return { period, values };
}

export interface FedRssItem {
  date: string;
  url: string;
  title: string;
}

/**
 * Parses https://www.federalreserve.gov/feeds/press_monetary.xml for FOMC statement links.
 * Catches deterministic monetaryYYYYMMDDa.htm as well as b/c suffix or unscheduled statements.
 */
export function parseFedMonetaryRss(xml: string): FedRssItem[] {
  const items: FedRssItem[] = [];
  for (const block of xml.split(/<item[\s>]/i).slice(1)) {
    const title = /<title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i.exec(block)?.[1]?.trim() ?? "";
    const link = /<link[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>/i.exec(block)?.[1]?.trim() ?? "";
    const match = /monetary(\d{4})(\d{2})(\d{2})[a-z]\.htm/i.exec(link);
    if (!match) continue;
    if (/minutes|implementation note/i.test(title) && !/fomc statement|federal reserve issues fomc statement/i.test(title)) {
      continue;
    }
    items.push({
      date: `${match[1]}-${match[2]}-${match[3]}`,
      url: link,
      title,
    });
  }
  return items;
}

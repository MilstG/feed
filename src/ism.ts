/**
 * ISM Report On Business parser.
 *
 * ISM does not publish an API. This file is the only place that knows how the
 * release page is worded. If a redesign breaks ingestion, change this parser
 * and its fixture in test/parsers.test.ts.
 */

export interface IsmPrint {
  headline: number | null;
  prices: number | null;
  new_orders: number | null;
  employment: number | null;
}

const INDEX =
  /(Manufacturing|Services|Non-Manufacturing)\s+PMI(?:®|&reg;|\u00ae)?\s+(?:registered|at)\s+([0-9]+(?:\.[0-9]+)?)/i;

const SUB = {
  new_orders: /New Orders Index(?:®|&reg;|\u00ae)?\s+(?:registered|at)\s+([0-9]+(?:\.[0-9]+)?)/i,
  prices: /Prices Index(?:®|&reg;|\u00ae)?\s+(?:registered|at)\s+([0-9]+(?:\.[0-9]+)?)/i,
  employment: /Employment Index(?:®|&reg;|\u00ae)?\s+(?:registered|at)\s+([0-9]+(?:\.[0-9]+)?)/i,
} as const;

function stripCell(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&reg;/gi, "®")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#174;/g, "®")
    .replace(/\s+/g, " ")
    .trim();
}

function parseNumberCell(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = /^([0-9]+(?:\.[0-9]+)?)%?$/.exec(raw.trim());
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function parseAtAGlanceTable(html: string): { kind: "manufacturing" | "services"; metrics: IsmPrint } | null {
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) ?? [];
  for (const table of tables) {
    const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((row) =>
      [...row[0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((cell) => stripCell(cell[1])),
    );
    let kind: "manufacturing" | "services" | null = null;
    let headline: number | null = null;
    let new_orders: number | null = null;
    let prices: number | null = null;
    let employment: number | null = null;

    for (const cells of rows) {
      if (cells.length < 2) continue;
      const label = cells[0].toLowerCase().replace(/®/g, "").trim();
      const current = parseNumberCell(cells[1]);
      if (current == null) continue;
      if (label === "manufacturing pmi") {
        kind = "manufacturing";
        headline = current;
      } else if (label === "services pmi" || label === "non-manufacturing pmi") {
        kind = "services";
        headline = current;
      } else if (label === "new orders") {
        new_orders = current;
      } else if (label === "prices") {
        prices = current;
      } else if (label === "employment") {
        employment = current;
      }
    }

    if (kind && headline != null) {
      return { kind, metrics: { headline, prices, new_orders, employment } };
    }
  }
  return null;
}

export function parseIsmReport(html: string): { kind: "manufacturing" | "services"; metrics: IsmPrint } | null {
  const fromTable = parseAtAGlanceTable(html);
  if (fromTable) return fromTable;

  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&reg;/gi, "®")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ");
  const headline = INDEX.exec(text);
  if (!headline) return null;
  const label = headline[1].toLowerCase();
  const kind = label.startsWith("manufacturing") ? "manufacturing" : "services";
  const read = (pattern: RegExp) => {
    const match = pattern.exec(text);
    return match ? Number(match[1]) : null;
  };
  return {
    kind,
    metrics: {
      headline: Number(headline[2]),
      prices: read(SUB.prices),
      new_orders: read(SUB.new_orders),
      employment: read(SUB.employment),
    },
  };
}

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

function matchMonthYear(text: string): string | null {
  const match =
    /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})\b/i.exec(
      text,
    );
  if (!match) return null;
  const month = MONTHS.indexOf(match[1].toLowerCase());
  if (month < 0) return null;
  return `${match[2]}-${String(month + 1).padStart(2, "0")}`;
}

export function ismPeriodFromText(html: string, fallback: string | null): string | null {
  // Prefer the page title or h1 (e.g. "Manufacturing PMI at 55.4%; November 2026 ISM Manufacturing PMI Report")
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (titleMatch) {
    const period = matchMonthYear(stripCell(titleMatch[1]));
    if (period) return period;
  }
  const h1Match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  if (h1Match) {
    const period = matchMonthYear(stripCell(h1Match[1]));
    if (period) return period;
  }
  const text = html.replace(/<[^>]+>/g, " ");
  return matchMonthYear(text) ?? fallback;
}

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
  /(Manufacturing|Services|Non-Manufacturing)\s+PMI(?:®|&reg;|\u00ae)?\s+registered\s+([0-9]+(?:\.[0-9]+)?)/i;

const SUB = {
  new_orders: /New Orders Index(?:®|&reg;|\u00ae)?\s+registered\s+([0-9]+(?:\.[0-9]+)?)/i,
  prices: /Prices Index(?:®|&reg;|\u00ae)?\s+registered\s+([0-9]+(?:\.[0-9]+)?)/i,
  employment: /Employment Index(?:®|&reg;|\u00ae)?\s+registered\s+([0-9]+(?:\.[0-9]+)?)/i,
} as const;

export function parseIsmReport(html: string): { kind: "manufacturing" | "services"; metrics: IsmPrint } | null {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&reg;/gi, "®")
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

export function ismPeriodFromText(html: string, fallback: string | null): string | null {
  const text = html.replace(/<[^>]+>/g, " ");
  const match =
    /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})\b/i.exec(
      text,
    );
  if (!match) return fallback;
  const month = [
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
  ].indexOf(match[1].toLowerCase());
  return `${match[2]}-${String(month + 1).padStart(2, "0")}`;
}

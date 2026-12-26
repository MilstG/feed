import { roundTo } from "./domain.js";
import type { AppConfig } from "./config.js";
import { parseFredObservations } from "./parsers.js";

const USER_AGENT = "us-macro-feed/1.0 (personal research feed; contact via repository owner)";

export interface TreasuryAuctionRecord {
  cusip: string;
  issue_date: string;
  record_date: string | null;
  security_type: string;
  security_term: string;
  high_yield: number | null;
  bid_to_cover: number | null;
  indirect_pct: number | null;
  direct_pct: number | null;
  primary_dealer_pct: number | null;
  offering_amount: number | null;
  accepted_amount: number | null;
  captured_at?: string;
  source_url: string | null;
  headline?: string;
}

export interface MarketRateRecord {
  obs_date: string;
  series: string;
  value: number;
  source: string;
  captured_at?: string;
}

export const RATE_SERIES_META: Record<string, { label: string; unit: string; fredId: string }> = {
  ust_2y: { label: "US 2-Year Treasury Yield", unit: "pct", fredId: "DGS2" },
  ust_5y: { label: "US 5-Year Treasury Yield", unit: "pct", fredId: "DGS5" },
  ust_10y: { label: "US 10-Year Treasury Yield", unit: "pct", fredId: "DGS10" },
  ust_30y: { label: "US 30-Year Treasury Yield", unit: "pct", fredId: "DGS30" },
  spread_2s10s: { label: "US 10Y-2Y Treasury Spread", unit: "pct", fredId: "T10Y2Y" },
  breakeven_5y5y: { label: "5Y5Y Forward Inflation Expectation", unit: "pct", fredId: "T5YIFR" },
};

const TARGET_TERMS = new Set(["2-Year", "5-Year", "10-Year", "30-Year"]);

export function formatAuctionHeadline(auction: Pick<TreasuryAuctionRecord, "security_term" | "security_type" | "high_yield" | "bid_to_cover" | "indirect_pct">): string {
  const parts: string[] = [];
  if (auction.high_yield != null) parts.push(`high yield ${auction.high_yield}%`);
  if (auction.bid_to_cover != null) parts.push(`BTC ${auction.bid_to_cover}x`);
  if (auction.indirect_pct != null) parts.push(`indirects ${auction.indirect_pct}%`);
  return `US ${auction.security_term} ${auction.security_type} Auction: ${parts.join(", ") || "completed"}`;
}

function parseNum(value: unknown): number | null {
  if (value == null || value === "" || value === "null") return null;
  const n = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/**
 * Parses the official US Treasury Fiscal Data API `auctions_query` JSON payload
 * for 2Y, 5Y, 10Y, and 30Y Note/Bond auctions.
 */
export function parseTreasuryAuctions(payload: unknown): TreasuryAuctionRecord[] {
  const rows = (payload as { data?: Array<Record<string, unknown>> })?.data;
  if (!Array.isArray(rows)) return [];
  const results: TreasuryAuctionRecord[] = [];
  for (const row of rows) {
    const cusip = String(row.cusip ?? "").trim();
    const issueDate = String(row.issue_date ?? "").trim();
    const securityType = String(row.security_type ?? "").trim();
    const securityTerm = String(row.security_term ?? "").trim();
    if (!cusip || !issueDate || !securityTerm) continue;
    if (!TARGET_TERMS.has(securityTerm)) continue;
    if (!/Note|Bond/i.test(securityType)) continue;

    const highYield = parseNum(row.high_yield ?? row.high_investment_rate);
    const bidToCover = parseNum(row.bid_to_cover_ratio);
    if (highYield == null && bidToCover == null) continue;
    const offeringAmount = parseNum(row.offering_amt);
    const acceptedAmount = parseNum(row.total_accepted);
    const indirectAccepted = parseNum(row.indirect_bidder_accepted);
    const directAccepted = parseNum(row.direct_bidder_accepted);
    const dealerAccepted = parseNum(row.primary_dealer_accepted);
    const compAccepted = parseNum(row.comp_accepted) ?? acceptedAmount;

    const pct = (part: number | null) =>
      part != null && compAccepted && compAccepted > 0 ? roundTo((part / compAccepted) * 100, 1) : null;

    const record: TreasuryAuctionRecord = {
      cusip,
      issue_date: issueDate,
      record_date: row.record_date ? String(row.record_date) : null,
      security_type: securityType,
      security_term: securityTerm,
      high_yield: highYield == null ? null : roundTo(highYield, 3),
      bid_to_cover: bidToCover == null ? null : roundTo(bidToCover, 2),
      indirect_pct: pct(indirectAccepted),
      direct_pct: pct(directAccepted),
      primary_dealer_pct: pct(dealerAccepted),
      offering_amount: offeringAmount,
      accepted_amount: acceptedAmount,
      source_url: "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/od/auctions_query",
    };
    record.headline = formatAuctionHeadline(record);
    results.push(record);
  }
  return results;
}

export async function fetchTreasuryAuctions(fetchImpl: typeof fetch = fetch): Promise<TreasuryAuctionRecord[]> {
  const url =
    "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/od/auctions_query" +
    "?filter=security_type:in:(Note,Bond)&sort=-issue_date&page[size]=40";
  const response = await fetchImpl(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Treasury Fiscal Data auctions failed (${response.status})`);
  return parseTreasuryAuctions(await response.json());
}

/**
 * Parses the official US Treasury Daily Par Yield Curve XML feed
 * (home.treasury.gov daily_treasury_yield_curve) into MarketRateRecord rows.
 */
export function parseTreasuryYieldCurveXml(xml: string): MarketRateRecord[] {
  const records: MarketRateRecord[] = [];
  const entries = xml.split(/<entry[\s>]/i).slice(1);
  for (const entry of entries) {
    const dateMatch = /<d:NEW_DATE[^>]*>(\d{4}-\d{2}-\d{2})/i.exec(entry);
    if (!dateMatch) continue;
    const obsDate = dateMatch[1];

    const readTag = (tag: string): number | null => {
      const m = new RegExp(`<d:${tag}[^>]*>([^<]+)</d:${tag}>`, "i").exec(entry);
      return m ? parseNum(m[1]) : null;
    };

    const y2 = readTag("BC_2YEAR");
    const y5 = readTag("BC_5YEAR");
    const y10 = readTag("BC_10YEAR");
    const y30 = readTag("BC_30YEAR");

    if (y2 != null) records.push({ obs_date: obsDate, series: "ust_2y", value: roundTo(y2, 3), source: "treasury" });
    if (y5 != null) records.push({ obs_date: obsDate, series: "ust_5y", value: roundTo(y5, 3), source: "treasury" });
    if (y10 != null) records.push({ obs_date: obsDate, series: "ust_10y", value: roundTo(y10, 3), source: "treasury" });
    if (y30 != null) records.push({ obs_date: obsDate, series: "ust_30y", value: roundTo(y30, 3), source: "treasury" });
    if (y2 != null && y10 != null) {
      records.push({ obs_date: obsDate, series: "spread_2s10s", value: roundTo(y10 - y2, 3), source: "treasury" });
    }
  }
  return records;
}

export async function fetchMarketRates(
  config: Pick<AppConfig, "fredApiKey">,
  fetchImpl: typeof fetch = fetch,
  options?: { history?: boolean },
): Promise<MarketRateRecord[]> {
  const results: MarketRateRecord[] = [];
  const wantHistory = options?.history === true;

  // 1. Official free US Treasury daily yield curve XML (current year)
  const year = new Date().getUTCFullYear();
  const xmlUrl = `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value=${year}`;
  try {
    const res = await fetchImpl(xmlUrl, {
      headers: { "user-agent": USER_AGENT, accept: "application/xml,text/xml,*/*" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      const parsed = parseTreasuryYieldCurveXml(await res.text());
      results.push(...(wantHistory ? parsed : parsed.slice(-100)));
    }
  } catch {
    // Fall through to FRED if configured
  }

  // 2. FRED for 5Y5Y inflation breakeven, deep history backfill (2000+), or backup yields if Treasury XML failed
  if (config.fredApiKey) {
    const seriesToFetch = !wantHistory && results.length > 0
      ? (["breakeven_5y5y"] as const)
      : (Object.keys(RATE_SERIES_META) as Array<keyof typeof RATE_SERIES_META>);

    await Promise.allSettled(
      seriesToFetch.map(async (key) => {
        const meta = RATE_SERIES_META[key];
        const query = wantHistory
          ? `series_id=${meta.fredId}&api_key=${encodeURIComponent(config.fredApiKey)}&file_type=json&observation_start=2000-01-01&sort_order=desc&limit=100000`
          : `series_id=${meta.fredId}&api_key=${encodeURIComponent(config.fredApiKey)}&file_type=json&sort_order=desc&limit=20`;
        const url = `https://api.stlouisfed.org/fred/series/observations?${query}`;
        const res = await fetchImpl(url, {
          headers: { "user-agent": USER_AGENT, accept: "application/json" },
          signal: AbortSignal.timeout(wantHistory ? 30_000 : 12_000),
        });
        if (!res.ok) return;
        const obs = parseFredObservations(await res.json());
        for (const item of obs) {
          results.push({
            obs_date: item.date,
            series: key,
            value: roundTo(item.value, 3),
            source: "fred",
          });
        }
      }),
    );
  }

  return results;
}

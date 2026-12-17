import type { AppConfig } from "./config.js";
import { redact } from "./config.js";

export interface ConsensusPoint {
  release: string;
  period: string;
  metric: string;
  consensus: number;
}

export interface ConsensusProvider {
  readonly name: string;
  enabled(): boolean;
  fetch(from: string, to: string): Promise<ConsensusPoint[]>;
}

interface TradingEvent {
  Date?: string;
  Event?: string;
  Category?: string;
  Reference?: string;
  Forecast?: string | number | null;
  Country?: string;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function createTradingEconomicsProvider(config: AppConfig, fetchImpl: typeof fetch = fetch): ConsensusProvider {
  return {
    name: "trading-economics",
    enabled: () => config.tradingEconomicsApiKey !== "",
    fetch: async (from, to) => {
      const key = encodeURIComponent(config.tradingEconomicsApiKey);
      const url = `https://api.tradingeconomics.com/calendar/country/united%20states/${from}/${to}?c=${key}&f=json`;
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`Trading Economics calendar failed (${response.status}) for ${redact(url)}`);
      const payload = (await response.json()) as TradingEvent[];
      return mapTradingEconomics(Array.isArray(payload) ? payload : []);
    },
  };
}

export function mapTradingEconomics(events: TradingEvent[]): ConsensusPoint[] {
  const points: ConsensusPoint[] = [];
  for (const event of events) {
    if (event.Country && !/united states/i.test(event.Country)) continue;
    const consensus = parseForecast(event.Forecast);
    if (consensus == null || !event.Date) continue;
    const mapped = mapEvent(event.Event ?? event.Category ?? "");
    if (!mapped) continue;
    const period = referencePeriod(event.Date, event.Reference ?? "", mapped.release);
    if (!period) continue;
    points.push({
      release: mapped.release,
      period,
      metric: mapped.metric,
      consensus: scaleConsensus(mapped, consensus, String(event.Forecast ?? "")),
    });
  }
  return points;
}

function parseForecast(value: TradingEvent["Forecast"]): number | null {
  if (value == null || value === "") return null;
  const match = String(value).replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const parsed = Number(match[0]);
  return Number.isFinite(parsed) ? parsed : null;
}

function mapEvent(name: string): { release: string; metric: string; scale: "nfp" | "claims" | "jolts" | "as-is" } | null {
  const text = name.toLowerCase();
  const rules: Array<[RegExp, string, string, "nfp" | "claims" | "jolts" | "as-is"]> = [
    [/core inflation rate mom|core cpi mom/, "cpi", "core_mm", "as-is"],
    [/inflation rate mom|cpi mom/, "cpi", "headline_mm", "as-is"],
    [/core inflation rate yoy|core cpi yoy/, "cpi", "core_yy", "as-is"],
    [/inflation rate yoy|cpi yoy/, "cpi", "headline_yy", "as-is"],
    [/non[- ]?farm payroll/, "jobs", "nfp", "nfp"],
    [/unemployment rate/, "jobs", "unemployment", "as-is"],
    [/average hourly earnings mom/, "jobs", "ahe_mm", "as-is"],
    [/average hourly earnings yoy/, "jobs", "ahe_yy", "as-is"],
    [/initial jobless claims/, "claims", "initial", "claims"],
    [/continuing jobless claims/, "claims", "continuing", "claims"],
    [/retail sales control|retail sales ex gas\/autos/, "retail", "control_mm", "as-is"],
    [/retail sales ex autos/, "retail", "ex_autos_mm", "as-is"],
    [/retail sales mom/, "retail", "headline_mm", "as-is"],
    [/core pce price.*qoq|core pce prices qoq|pce price index excluding food and energy qoq/, "gdp", "core_pce_qq", "as-is"],
    [/gdp growth rate/, "gdp", "real_qq_saar", "as-is"],
    [/core pce price index yoy|core pce yoy/, "pce", "core_yy", "as-is"],
    [/pce price index yoy|pce yoy/, "pce", "headline_yy", "as-is"],
    [/core pce price index mom|core pce mom/, "pce", "core_mm", "as-is"],
    [/pce price index mom|pce mom/, "pce", "headline_mm", "as-is"],
    [/personal spending/, "pce", "spending_mm", "as-is"],
    [/core ppi mom|ppi ex food/, "ppi", "core_mm", "as-is"],
    [/ppi mom/, "ppi", "final_demand_mm", "as-is"],
    [/core ppi yoy/, "ppi", "core_yy", "as-is"],
    [/ppi yoy/, "ppi", "final_demand_yy", "as-is"],
    [/jolts? job openings/, "jolts", "openings", "jolts"],
    [/jolts? hires/, "jolts", "hires", "jolts"],
    [/jolts? quits/, "jolts", "quits", "jolts"],
    [/ism manufacturing prices|ism manufacturing pmi prices/, "ism_manufacturing", "prices", "as-is"],
    [/ism manufacturing new orders/, "ism_manufacturing", "new_orders", "as-is"],
    [/ism manufacturing employment/, "ism_manufacturing", "employment", "as-is"],
    [/ism manufacturing pmi|ism manufacturing/, "ism_manufacturing", "headline", "as-is"],
    [/ism (?:services|non-manufacturing) prices/, "ism_services", "prices", "as-is"],
    [/ism (?:services|non-manufacturing) new orders/, "ism_services", "new_orders", "as-is"],
    [/ism (?:services|non-manufacturing) employment/, "ism_services", "employment", "as-is"],
    [/ism (?:services|non-manufacturing)/, "ism_services", "headline", "as-is"],
    [/employment cost index.*wage/, "eci", "wages_qq", "as-is"],
    [/employment cost index/, "eci", "total_comp_qq", "as-is"],
  ];
  for (const [pattern, release, metric, scale] of rules) {
    if (pattern.test(text)) return { release, metric, scale };
  }
  return null;
}

function scaleConsensus(
  mapped: { scale: "nfp" | "claims" | "jolts" | "as-is" },
  value: number,
  raw: string,
): number {
  const thousands = /k\b/i.test(raw);
  if (mapped.scale === "nfp") {
    if (thousands) return value;
    return Math.abs(value) >= 2000 ? value / 1000 : value;
  }
  if (mapped.scale === "claims") {
    if (thousands || Math.abs(value) < 10_000) return value * 1000;
    return value;
  }
  if (mapped.scale === "jolts") {
    if (Math.abs(value) < 100) return value * 1000;
    return value;
  }
  return value;
}

export function referencePeriod(eventDate: string, reference: string, release: string): string | null {
  const event = new Date(eventDate);
  if (Number.isNaN(event.getTime())) return null;
  const eventYear = event.getUTCFullYear();
  const eventMonth = event.getUTCMonth();
  const text = reference.trim();
  if (release === "gdp" || release === "eci") {
    const quarter = /Q([1-4])/i.exec(text);
    if (!quarter) return null;
    const q = Number(quarter[1]);
    const year = q > Math.floor(eventMonth / 3) + 1 && eventMonth < 2 ? eventYear - 1 : eventYear;
    return `${year}-Q${q}`;
  }
  if (release === "claims") {
    const named = /([A-Za-z]+)\s+(\d{1,2})/.exec(text) ?? /(\d{1,2})\s+([A-Za-z]+)/.exec(text);
    if (named) {
      const monthName = /[A-Za-z]+/.exec(named[0])?.[0] ?? "";
      const day = Number(/\d+/.exec(named[0])?.[0]);
      const month = MONTHS.indexOf(monthName.slice(0, 3).toLowerCase());
      if (month >= 0 && day) {
        const year = month > eventMonth + 1 ? eventYear - 1 : eventYear;
        return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      }
    }
    return null;
  }
  const monthName = MONTHS.findIndex((month) => text.toLowerCase().startsWith(month));
  if (monthName >= 0) {
    const explicit = /(20\d{2})/.exec(text);
    const year = explicit ? Number(explicit[1]) : monthName > eventMonth ? eventYear - 1 : eventYear;
    return `${year}-${String(monthName + 1).padStart(2, "0")}`;
  }
  return null;
}

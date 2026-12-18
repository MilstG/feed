import { DateTime } from "luxon";
import type { Db } from "./db.js";
import { ZONE, nyNow, weekBounds } from "./domain.js";
import {
  latestFomc,
  latestFomcMinutes,
  latestMarketRates,
  latestPrints,
  listCalendar,
  listConsensusForEntries,
  listFedSpeeches,
  listTreasuryAuctions,
  type FomcRecord,
  type PrintRecord,
  type StoredCalendarEntry,
} from "./store.js";
import type { FedSpeechRecord, FomcMinutesRecord } from "./fed-extra.js";
import type { MarketRateRecord, TreasuryAuctionRecord } from "./treasury.js";

export interface BriefingCalendarItem extends StoredCalendarEntry {
  consensus: Record<string, { value: number; source: string }>;
}

export interface BriefingPayload {
  scope: "today" | "week";
  generated_at: string;
  timezone: "America/New_York";
  from: string;
  to: string;
  upcoming_calendar: BriefingCalendarItem[];
  recent_surprises: Array<{
    release: string;
    name: string;
    period: string;
    headline: string;
    captured_at: string | null;
    surprises: Record<string, { actual: number | null; consensus: number | null; surprise: number | null; unit: string }>;
  }>;
  latest_fomc: FomcRecord | null;
  latest_fomc_minutes: FomcMinutesRecord | null;
  recent_speeches: FedSpeechRecord[];
  recent_auctions: TreasuryAuctionRecord[];
  rates_snapshot: MarketRateRecord[];
}

export async function buildBriefing(db: Db, scope: "today" | "week", now = DateTime.now()): Promise<BriefingPayload> {
  const local = nyNow(now);
  const { from, to } = scope === "today" ? { from: local.toISODate()!, to: local.toISODate()! } : weekBounds(now);

  const [calendar, prints, fomc, minutes, speeches, auctions, rates] = await Promise.all([
    listCalendar(db, from, to),
    latestPrints(db),
    latestFomc(db),
    latestFomcMinutes(db),
    listFedSpeeches(db, 8),
    listTreasuryAuctions(db, { limit: 6 }),
    latestMarketRates(db),
  ]);

  const consensusMap = await listConsensusForEntries(db, calendar);
  const upcoming_calendar: BriefingCalendarItem[] = calendar.map((entry) => ({
    ...entry,
    consensus: consensusMap.get(`${entry.release}:${entry.period}`) ?? {},
  }));

  const recent_surprises = prints
    .map((p: PrintRecord) => {
      const surprises: Record<string, { actual: number | null; consensus: number | null; surprise: number | null; unit: string }> = {};
      for (const [k, m] of Object.entries(p.metrics)) {
        if (m.surprise != null) {
          surprises[k] = { actual: m.actual, consensus: m.consensus, surprise: m.surprise, unit: m.unit };
        }
      }
      return {
        release: p.release,
        name: p.name,
        period: p.period,
        headline: p.headline,
        captured_at: p.captured_at,
        surprises,
      };
    })
    .filter((item) => Object.keys(item.surprises).length > 0);

  return {
    scope,
    generated_at: new Date().toISOString(),
    timezone: ZONE,
    from,
    to,
    upcoming_calendar,
    recent_surprises,
    latest_fomc: fomc,
    latest_fomc_minutes: minutes,
    recent_speeches: speeches,
    recent_auctions: auctions,
    rates_snapshot: rates,
  };
}

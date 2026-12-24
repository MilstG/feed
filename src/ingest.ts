import type { AppConfig } from "./config.js";
import { redact } from "./config.js";
import type { ConsensusProvider } from "./consensus.js";
import type { Db } from "./db.js";
import { feedEvents, type FeedEvent } from "./events.js";
import {
  fetchFedSpeeches,
  fetchFomcMinutesDirect,
  type FedSpeechRecord,
  type FomcMinutesRecord,
} from "./fed-extra.js";
import {
  fetchHousingBoard,
  fetchLiquidityBoard,
  fetchVixBoard,
  type FredFetchOptions,
  type HousingBoardPayload,
  type LiquidityBoardPayload,
  type VixBoardPayload,
} from "./fred-boards.js";
import { fetchNowcastConsensus } from "./nowcast.js";
import {
  bundledHistory,
  fetchCalendars,
  fetchFomcDirect,
  fetchFredBackup,
  fetchPrimary,
  fetchRecentFomc,
  isBeaGdpEstimatePublished,
  raceReleaseForPeriod,
  type SourceBundle,
} from "./sources.js";
import {
  applyConsensus,
  ensureRuleCalendar,
  getFomc,
  getFomcMinutes,
  publishLatest,
  recordFeedEvent,
  replaceHistory,
  upsertCalendar,
  upsertFedSpeech,
  upsertFomc,
  upsertFomcMinutes,
  upsertFredSnapshot,
  upsertMarketRates,
  upsertTreasuryAuctions,
  type FomcRecord,
  type FredSnapshotRecord,
  type HistoryRow,
  type PublishResult,
} from "./store.js";
import { fetchMarketRates, fetchTreasuryAuctions, type TreasuryAuctionRecord } from "./treasury.js";

export interface IngestErrorDetail {
  key: string;
  message: string;
  at: string;
  count: number;
}

export const ingestErrors = new Map<string, string>();
const ingestErrorMeta = new Map<string, { at: string; count: number }>();
const reconcileTimers = new Set<ReturnType<typeof setTimeout>>();

export function recordIngestError(key: string, error: unknown): void {
  const msg = message(error);
  ingestErrors.set(key, msg);
  const prev = ingestErrorMeta.get(key);
  ingestErrorMeta.set(key, {
    at: new Date().toISOString(),
    count: (prev?.count ?? 0) + 1,
  });
}

export function clearIngestError(key: string): void {
  ingestErrors.delete(key);
  ingestErrorMeta.delete(key);
}

export function listIngestErrorDetails(): IngestErrorDetail[] {
  const details: IngestErrorDetail[] = [];
  for (const [key, msg] of ingestErrors.entries()) {
    const meta = ingestErrorMeta.get(key);
    details.push({
      key,
      message: msg,
      at: meta?.at ?? new Date().toISOString(),
      count: meta?.count ?? 1,
    });
  }
  return details.sort((a, b) => b.at.localeCompare(a.at));
}

export function clearReconcileTimers(): void {
  for (const timer of reconcileTimers) clearTimeout(timer);
  reconcileTimers.clear();
}

export async function refreshCalendars(db: Db): Promise<number> {
  const entries = await fetchCalendars();
  await upsertCalendar(db, entries);
  await ensureRuleCalendar(db);
  try {
    for (const decision of await fetchRecentFomc()) {
      const existing = await getFomc(db, decision.meeting_date);
      const saved = await upsertFomc(db, decision);
      const changed =
        !existing ||
        existing.change_bps !== saved.change_bps ||
        existing.target_high !== saved.target_high ||
        (!existing.sep && saved.sep != null);
      if (!changed) continue;
      await emitFomcEvent(db, saved, !existing, "fed-calendar");
    }
    clearIngestError("fomc");
  } catch (error) {
    recordIngestError("fomc", error);
  }
  return entries.length;
}

export async function prefetchConsensus(db: Db, provider: ConsensusProvider): Promise<number> {
  let total = 0;

  // 1. Free public nowcast fallbacks (Cleveland Fed CPI/PCE + Atlanta Fed GDPNow + NY Fed Nowcast)
  // Always lower priority than Trading Economics and manual overrides.
  try {
    const nowcasts = await fetchNowcastConsensus();
    if (nowcasts.length) {
      await applyConsensus(db, nowcasts, "nowcast");
      total += nowcasts.length;
    }
    clearIngestError("nowcast");
  } catch (error) {
    recordIngestError("nowcast", error);
  }

  // 2. Trading Economics consensus (when API key is configured)
  if (provider.enabled()) {
    try {
      const today = new Date();
      const from = new Date(today.getTime() - 1000 * 60 * 60 * 24 * 14).toISOString().slice(0, 10);
      const to = new Date(today.getTime() + 1000 * 60 * 60 * 24 * 14).toISOString().slice(0, 10);
      const points = await provider.fetch(from, to);
      await applyConsensus(db, points, provider.name);
      total += points.length;
      clearIngestError("consensus");
    } catch (error) {
      recordIngestError("consensus", error);
    }
  }

  return total;
}

export async function backfillAll(db: Db, config: AppConfig, provider: ConsensusProvider): Promise<void> {
  await prefetchConsensus(db, provider);
  await pollFedSpeeches(db, false).catch((error: unknown) => {
    recordIngestError("speeches", error);
  });
  await pollTreasuryAuctions(db, false).catch((error: unknown) => {
    recordIngestError("treasury", error);
  });
  await pollMarketRates(db, config).catch((error: unknown) => {
    recordIngestError("rates", error);
  });

  const releases = [
    "cpi",
    "jobs",
    "ppi",
    "jolts",
    "eci",
    "pce",
    "gdp",
    "retail",
    "claims",
    "ism_manufacturing",
    "ism_services",
  ];
  if (config.fredApiKey) {
    releases.push(
      "umich",
      "durable_goods",
      "housing_starts",
      "industrial_production",
      "empire_state",
      "philly_fed",
    );
  }

  for (const release of releases) {
    try {
      await ingestRelease(db, release, config, provider, "backfill");
      clearIngestError(release);
    } catch (error) {
      recordIngestError(release, error);
    }
  }

  if (config.fredApiKey) {
    await pollHousingBoard(db, config, { emitEvents: false }).catch((error: unknown) => {
      recordIngestError("housing", error);
    });
    await pollLiquidityBoard(db, config, { emitEvents: false }).catch((error: unknown) => {
      recordIngestError("liquidity", error);
    });
    await pollVixBoard(db, config, { emitEvents: false }).catch((error: unknown) => {
      recordIngestError("vix", error);
    });
  }
}

export interface IngestPollOptions {
  targetPeriod?: string;
  scheduledAt?: string | null;
  estimate?: string | null;
}

export async function ingestRelease(
  db: Db,
  release: string,
  config: AppConfig,
  provider: ConsensusProvider,
  mode: "backfill" | "poll",
  options?: IngestPollOptions,
): Promise<PublishResult | null> {
  let bundle: SourceBundle;
  let needsReconcile = false;

  // For BEA GDP revision estimates (second/third/updated), the period already exists in BEA's NIPA API
  // from the earlier estimate. Confirm via BEA's official RSS feed that the new estimate is actually live
  // before pulling the NIPA table so we never re-emit stale prior-estimate numbers at T-2s..T+0s.
  if (
    mode === "poll" &&
    release === "gdp" &&
    options?.targetPeriod &&
    options.estimate &&
    options.estimate !== "advance"
  ) {
    const published = await isBeaGdpEstimatePublished(options.targetPeriod, options.estimate);
    if (published === false) return null;
  }

  if (mode === "poll" && options?.targetPeriod) {
    const raced = await raceReleaseForPeriod(release, options.targetPeriod, config);
    if (!raced) return null;
    bundle = raced.bundle;
    needsReconcile = raced.needsReconcile;
  } else {
    try {
      bundle = await loadBundle(release, config);
    } catch (error) {
      if (mode === "backfill") await fillHistory(db, release, []);
      throw error;
    }
  }

  const rows: HistoryRow[] = bundle.actuals.map((row) => ({
    ...row,
    estimate:
      options?.estimate && options.targetPeriod && row.period === options.targetPeriod
        ? options.estimate
        : row.estimate,
    source: bundle.source,
    sourceUrl: row.sourceUrl ?? bundle.sourceUrl,
  }));
  if (mode === "backfill" && rows.length < 12) await fillHistory(db, release, rows);
  if (!rows.length) return null;

  let result: PublishResult | null = null;
  if (mode === "backfill") {
    await replaceHistory(db, release, rows, bundle.source);
    return null;
  }

  const capturedAt = new Date().toISOString();
  const scheduledAt = options?.scheduledAt ?? null;
  const lagMs = scheduledAt ? Math.max(0, Math.round(Date.parse(capturedAt) - Date.parse(scheduledAt))) : null;

  result = await publishLatest(db, release, rows, bundle.source, {
    capturedAt,
    scheduledAt,
    lagMs,
  });

  // Emit IMMEDIATELY without blocking on consensus HTTP requests
  if (result.changed && result.print) {
    await publishFeedEvent(db, {
      type: "print",
      release,
      period: result.print.period,
      created: result.created,
      at: capturedAt,
      headline: result.print.headline,
      source: bundle.source,
      lag_ms: result.print.lag_ms,
      print: result.print,
    });
  }

  // If a fast-path HTML release beat the timeseries API, reconcile revisions quietly later
  if (needsReconcile && result.created) {
    const timer = setTimeout(() => {
      reconcileTimers.delete(timer);
      void loadBundle(release, config)
        .then(async (structured) => {
          if (!structured.actuals.length) return;
          const fullRows = structured.actuals.map((row) => ({
            ...row,
            source: structured.source,
            sourceUrl: row.sourceUrl ?? structured.sourceUrl,
          }));
          await publishLatest(db, release, fullRows, structured.source);
        })
        .catch(() => undefined);
    }, 60_000);
    timer.unref?.();
    reconcileTimers.add(timer);
  }

  // Non-blocking background consensus refresh if any metric is missing consensus
  if (result.print) {
    const missingConsensus = Object.values(result.print.metrics).some((m) => m.consensus == null);
    if (missingConsensus) {
      void prefetchConsensus(db, provider);
    }
  }

  return result;
}

// Adds the bundled FRED history under whatever the live source returned. A stored print from an official source is never replaced.
async function fillHistory(db: Db, release: string, rows: HistoryRow[]): Promise<void> {
  const history = await bundledHistory(release);
  if (!history.length) return;
  const keep = new Set(rows.map((row) => row.period));
  const stored = await db.query<{ period: string }>(
    "select period from release_prints where release_id = $1 and source not in ('seed', 'fred')",
    [release],
  );
  for (const row of stored) keep.add(row.period);
  const fill: HistoryRow[] = history
    .filter((row) => !keep.has(row.period))
    .map((row) => ({ ...row, source: "fred", sourceUrl: "https://fred.stlouisfed.org/" }));
  if (fill.length) await replaceHistory(db, release, fill, "fred");
}

export async function pollFomcMeeting(
  db: Db,
  meetingDate: string,
  isSep: boolean,
): Promise<{ decision: FomcRecord | null; complete: boolean }> {
  const decision = await fetchFomcDirect(meetingDate, isSep);
  if (!decision) return { decision: null, complete: false };

  const existing = await getFomc(db, decision.meeting_date);
  const saved = await upsertFomc(db, decision);
  const changed =
    !existing ||
    existing.change_bps !== saved.change_bps ||
    existing.target_high !== saved.target_high ||
    (!existing.sep && saved.sep != null);

  if (changed) {
    await emitFomcEvent(db, saved, !existing, "fed-direct");
  }

  const complete = !isSep || saved.sep != null;
  return { decision: saved, complete };
}

export async function pollFomcMinutesMeeting(
  db: Db,
  meetingDate: string,
): Promise<{ minutes: FomcMinutesRecord | null; created: boolean }> {
  const fetched = await fetchFomcMinutesDirect(meetingDate);
  if (!fetched) return { minutes: null, created: false };

  const existing = await getFomcMinutes(db, meetingDate);
  const saved = await upsertFomcMinutes(db, fetched);
  const created = !existing;
  if (created) {
    await publishFeedEvent(db, {
      type: "fomc_minutes",
      meeting_date: saved.meeting_date,
      created: true,
      at: new Date().toISOString(),
      headline: saved.headline,
      source: "fed-direct",
      fomc_minutes: saved,
    });
  }
  return { minutes: saved, created };
}

export async function pollFedSpeeches(
  db: Db,
  emitEvents = true,
): Promise<{ total: number; created: FedSpeechRecord[] }> {
  const speeches = await fetchFedSpeeches();
  const created: FedSpeechRecord[] = [];
  for (const speech of speeches.slice(0, 20)) {
    const result = await upsertFedSpeech(db, speech);
    if (result.created) {
      created.push(result.speech);
      if (emitEvents) {
        await publishFeedEvent(db, {
          type: "speech",
          speech_id: result.speech.id,
          created: true,
          at: new Date().toISOString(),
          headline: `${result.speech.speaker}: ${result.speech.title}`,
          source: "fed-rss",
          speech: result.speech,
        });
      }
    }
  }
  clearIngestError("speeches");
  return { total: speeches.length, created };
}

export async function pollTreasuryAuctions(
  db: Db,
  emitEvents = true,
): Promise<{ total: number; created: TreasuryAuctionRecord[] }> {
  const auctions = await fetchTreasuryAuctions();
  const result = await upsertTreasuryAuctions(db, auctions);
  if (emitEvents) {
    for (const auction of result.created) {
      await publishFeedEvent(db, {
        type: "treasury_auction",
        cusip: auction.cusip,
        period: auction.issue_date,
        created: true,
        at: new Date().toISOString(),
        headline: auction.headline,
        source: "treasury-fiscal-data",
        treasury_auction: auction,
      });
    }
  }
  clearIngestError("treasury");
  return result;
}

export async function pollMarketRates(db: Db, config: AppConfig): Promise<{ count: number }> {
  const rates = await fetchMarketRates(config);
  const count = await upsertMarketRates(db, rates);
  clearIngestError("rates");
  return { count };
}

export interface FredBoardPollOptions extends FredFetchOptions {
  emitEvents?: boolean;
}

export async function pollHousingBoard(
  db: Db,
  config: Pick<AppConfig, "fredApiKey">,
  options?: FredBoardPollOptions,
): Promise<{ snapshot: FredSnapshotRecord<HousingBoardPayload>; created: boolean; changed: boolean }> {
  const { payload, sig } = await fetchHousingBoard(config, options);
  const result = await upsertFredSnapshot(db, "housing", payload, sig, options?.nowMs);
  clearIngestError("housing");
  if (options?.emitEvents !== false && result.changed) {
    const rate30 = payload.series.rate30?.last;
    const spread = payload.series.spread?.last;
    await publishFeedEvent(db, {
      type: "fred_board",
      board: "housing",
      data_ts: result.snapshot.data_ts,
      as_of: result.snapshot.as_of,
      created: result.created,
      at: new Date().toISOString(),
      headline: `FRED Housing board updated (${Object.keys(payload.series).length}/7 series)`,
      source: "fred",
      summary: {
        series_count: Object.keys(payload.series).length,
        missing_count: payload.missing.length,
        rate30: rate30 ? `${rate30.v}% (${rate30.d})` : null,
        spread_bp: spread ? `${spread.v}bp (${spread.d})` : null,
      },
    });
  }
  return result;
}

export async function pollLiquidityBoard(
  db: Db,
  config: Pick<AppConfig, "fredApiKey">,
  options?: FredBoardPollOptions,
): Promise<{ snapshot: FredSnapshotRecord<LiquidityBoardPayload>; created: boolean; changed: boolean }> {
  const { payload, sig } = await fetchLiquidityBoard(config, options);
  const result = await upsertFredSnapshot(db, "liquidity", payload, sig, options?.nowMs);
  clearIngestError("liquidity");
  if (options?.emitEvents !== false && result.changed) {
    const netLast = payload.derived?.last;
    await publishFeedEvent(db, {
      type: "fred_board",
      board: "liquidity",
      data_ts: result.snapshot.data_ts,
      as_of: result.snapshot.as_of,
      created: result.created,
      at: new Date().toISOString(),
      headline: netLast
        ? `Fed H.4.1 Liquidity: net $${netLast.v}B (${netLast.d})`
        : `Fed H.4.1 Liquidity board updated (${Object.keys(payload.levels).length}/10 series)`,
      source: "fred",
      summary: {
        net_liq_bn: netLast?.v ?? null,
        net_liq_date: netLast?.d ?? null,
        pct_gdp: netLast?.pctGdp ?? null,
        series_count: Object.keys(payload.levels).length,
      },
    });
  }
  return result;
}

export async function pollVixBoard(
  db: Db,
  config: Pick<AppConfig, "fredApiKey">,
  options?: FredBoardPollOptions,
): Promise<{ snapshot: FredSnapshotRecord<VixBoardPayload>; created: boolean; changed: boolean }> {
  const { payload, sig } = await fetchVixBoard(config, options);
  const result = await upsertFredSnapshot(db, "vix", payload, sig, options?.nowMs);
  clearIngestError("vix");
  if (options?.emitEvents !== false && result.changed) {
    await publishFeedEvent(db, {
      type: "fred_board",
      board: "vix",
      data_ts: result.snapshot.data_ts,
      as_of: result.snapshot.as_of,
      created: result.created,
      at: new Date().toISOString(),
      headline: `FRED VIXCLS: ${payload.last.v} (${payload.last.d})`,
      source: "fred",
      summary: {
        last_v: payload.last.v,
        last_d: payload.last.d,
        n: payload.n,
      },
    });
  }
  return result;
}

export async function publishFeedEvent(db: Db, event: FeedEvent): Promise<FeedEvent> {
  const persisted = await recordFeedEvent(db, event).catch(() => event);
  feedEvents.emit("event", persisted);
  return persisted;
}

async function emitFomcEvent(db: Db, decision: FomcRecord, created: boolean, source: string): Promise<void> {
  await publishFeedEvent(db, {
    type: "fomc",
    meeting_date: decision.meeting_date,
    created,
    at: new Date().toISOString(),
    headline: decision.headline,
    source,
    lag_ms: decision.lag_ms ?? null,
    fomc: decision,
  });
}

async function loadBundle(release: string, config: AppConfig): Promise<SourceBundle> {
  try {
    const primary = await fetchPrimary(release, config);
    if (primary.actuals.length) return primary;
  } catch (error) {
    const backup = await fetchFredBackup(release, config).catch(() => null);
    if (backup?.actuals.length) return backup;
    throw error;
  }
  const backup = await fetchFredBackup(release, config);
  if (backup?.actuals.length) return backup;
  throw new Error(`No observations for ${release}`);
}

function message(error: unknown): string {
  return redact(error instanceof Error ? error.message : String(error)).slice(0, 300);
}

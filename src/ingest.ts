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
import { fetchNowcastConsensus } from "./nowcast.js";
import {
  bundledHistory,
  fetchCalendars,
  fetchFomcDirect,
  fetchFredBackup,
  fetchPrimary,
  fetchRecentFomc,
  raceReleaseForPeriod,
  type SourceBundle,
} from "./sources.js";
import {
  applyConsensus,
  ensureRuleCalendar,
  getFomc,
  getFomcMinutes,
  publishLatest,
  replaceHistory,
  upsertCalendar,
  upsertFedSpeech,
  upsertFomc,
  upsertFomcMinutes,
  type FomcRecord,
  type HistoryRow,
  type PublishResult,
} from "./store.js";

export const ingestErrors = new Map<string, string>();
const reconcileTimers = new Set<ReturnType<typeof setTimeout>>();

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
      emitFomcEvent(saved, !existing, "fed-calendar");
    }
    ingestErrors.delete("fomc");
  } catch (error) {
    ingestErrors.set("fomc", message(error));
  }
  return entries.length;
}

export async function prefetchConsensus(db: Db, provider: ConsensusProvider): Promise<number> {
  let total = 0;

  // 1. Free public nowcast fallbacks (Cleveland Fed CPI/PCE + Atlanta Fed GDPNow)
  // Always lower priority than Trading Economics and manual overrides.
  try {
    const nowcasts = await fetchNowcastConsensus();
    if (nowcasts.length) {
      await applyConsensus(db, nowcasts, "nowcast");
      total += nowcasts.length;
    }
    ingestErrors.delete("nowcast");
  } catch (error) {
    ingestErrors.set("nowcast", message(error));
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
      ingestErrors.delete("consensus");
    } catch (error) {
      ingestErrors.set("consensus", message(error));
    }
  }

  return total;
}

export async function backfillAll(db: Db, config: AppConfig, provider: ConsensusProvider): Promise<void> {
  await prefetchConsensus(db, provider);
  await pollFedSpeeches(db, false).catch((error: unknown) => {
    ingestErrors.set("speeches", message(error));
  });
  for (const release of [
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
  ]) {
    try {
      await ingestRelease(db, release, config, provider, "backfill");
      ingestErrors.delete(release);
    } catch (error) {
      ingestErrors.set(release, message(error));
    }
  }
}

export interface IngestPollOptions {
  targetPeriod?: string;
  scheduledAt?: string | null;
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
    const event: FeedEvent = {
      type: "print",
      release,
      period: result.print.period,
      created: result.created,
      at: capturedAt,
      headline: result.print.headline,
      source: bundle.source,
      lag_ms: result.print.lag_ms,
      print: result.print,
    };
    feedEvents.emit("event", event);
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
    emitFomcEvent(saved, !existing, "fed-direct");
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
    const event: FeedEvent = {
      type: "fomc_minutes",
      meeting_date: saved.meeting_date,
      created: true,
      at: new Date().toISOString(),
      headline: saved.headline,
      source: "fed-direct",
      fomc_minutes: saved,
    };
    feedEvents.emit("event", event);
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
        const event: FeedEvent = {
          type: "speech",
          speech_id: result.speech.id,
          created: true,
          at: new Date().toISOString(),
          headline: `${result.speech.speaker}: ${result.speech.title}`,
          source: "fed-rss",
          speech: result.speech,
        };
        feedEvents.emit("event", event);
      }
    }
  }
  ingestErrors.delete("speeches");
  return { total: speeches.length, created };
}

function emitFomcEvent(decision: FomcRecord, created: boolean, source: string): void {
  const event: FeedEvent = {
    type: "fomc",
    meeting_date: decision.meeting_date,
    created,
    at: new Date().toISOString(),
    headline: decision.headline,
    source,
    lag_ms: decision.lag_ms ?? null,
    fomc: decision,
  };
  feedEvents.emit("event", event);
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

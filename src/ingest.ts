import type { AppConfig } from "./config.js";
import { redact } from "./config.js";
import type { ConsensusProvider } from "./consensus.js";
import type { Db } from "./db.js";
import { feedEvents, type FeedEvent } from "./events.js";
import { fetchCalendars, fetchFredBackup, fetchPrimary, fetchRecentFomc, type SourceBundle } from "./sources.js";
import { applyConsensus, ensureRuleCalendar, getFomc, publishLatest, replaceHistory, upsertCalendar, upsertFomc, type PublishResult } from "./store.js";

export const ingestErrors = new Map<string, string>();

export async function refreshCalendars(db: Db): Promise<number> {
  const entries = await fetchCalendars();
  await upsertCalendar(db, entries);
  await ensureRuleCalendar(db);
  try {
    for (const decision of await fetchRecentFomc()) {
      const existing = await getFomc(db, decision.meeting_date);
      await upsertFomc(db, decision);
      const changed = !existing || existing.change_bps !== decision.change_bps || existing.target_high !== decision.target_high;
      if (!changed) continue;
      const event: FeedEvent = {
        type: "fomc",
        meeting_date: decision.meeting_date,
        created: !existing,
        at: new Date().toISOString(),
      };
      feedEvents.emit("event", event);
    }
    ingestErrors.delete("fomc");
  } catch (error) {
    ingestErrors.set("fomc", message(error));
  }
  return entries.length;
}

export async function backfillAll(db: Db, config: AppConfig, provider: ConsensusProvider): Promise<void> {
  for (const release of ["cpi", "jobs", "ppi", "jolts", "eci", "pce", "gdp", "retail", "claims", "ism_manufacturing", "ism_services"]) {
    try {
      await ingestRelease(db, release, config, provider, "backfill");
      ingestErrors.delete(release);
    } catch (error) {
      ingestErrors.set(release, message(error));
    }
  }
}

export async function ingestRelease(
  db: Db,
  release: string,
  config: AppConfig,
  provider: ConsensusProvider,
  mode: "backfill" | "poll",
): Promise<PublishResult | null> {
  const bundle = await loadBundle(release, config);
  const rows = bundle.actuals.map((row) => ({
    ...row,
    source: bundle.source,
    sourceUrl: row.sourceUrl ?? bundle.sourceUrl,
  }));
  if (!rows.length) return null;
  let result: PublishResult | null = null;
  if (mode === "backfill") {
    await replaceHistory(db, release, rows, bundle.source);
  } else {
    result = await publishLatest(db, release, rows, bundle.source);
  }
  if (provider.enabled()) {
    try {
      const today = new Date();
      const from = new Date(today.getTime() - 1000 * 60 * 60 * 24 * 45).toISOString().slice(0, 10);
      const to = new Date(today.getTime() + 1000 * 60 * 60 * 24 * 10).toISOString().slice(0, 10);
      const points = (await provider.fetch(from, to)).filter((point) => point.release === release);
      await applyConsensus(db, points);
    } catch (error) {
      ingestErrors.set("consensus", message(error));
    }
  }
  if (mode === "poll" && result?.changed && result.print) {
    const event: FeedEvent = {
      type: "print",
      release,
      period: result.print.period,
      created: result.created,
      at: new Date().toISOString(),
    };
    feedEvents.emit("event", event);
  }
  return result;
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

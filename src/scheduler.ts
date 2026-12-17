import { DateTime } from "luxon";
import type { AppConfig } from "./config.js";
import { createTradingEconomicsProvider } from "./consensus.js";
import type { Db } from "./db.js";
import { ZONE, inPollWindow } from "./domain.js";
import { feedEvents, type FeedEvent } from "./events.js";
import { backfillAll, ingestErrors, ingestRelease, refreshCalendars } from "./ingest.js";
import { fetchRecentFomc } from "./sources.js";
import { getFomc, getPrint, listCalendar, upsertFomc } from "./store.js";

export function startScheduler(db: Db, config: AppConfig): () => void {
  const provider = createTradingEconomicsProvider(config);
  let running = false;
  let calendarDay = "";

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const now = DateTime.now().setZone(ZONE);
      const day = now.toISODate() ?? "";
      if (day && day !== calendarDay) {
        try {
          await refreshCalendars(db);
          calendarDay = day;
          ingestErrors.delete("calendar");
        } catch (error) {
          ingestErrors.set("calendar", error instanceof Error ? error.message : String(error));
        }
      }
      const entries = await listCalendar(db, day, day);
      for (const entry of entries) {
        if (!inPollWindow(now, entry.date, entry.time, config.pollWindowMinutes)) continue;
        if (entry.release === "fomc") {
          await pollFomc(db);
          continue;
        }
        const existing = await getPrint(db, entry.release, entry.period);
        if (existing && existing.source !== "seed") continue;
        try {
          await ingestRelease(db, entry.release, config, provider, "poll");
          ingestErrors.delete(entry.release);
        } catch (error) {
          ingestErrors.set(entry.release, error instanceof Error ? error.message : String(error));
        }
      }
    } finally {
      running = false;
    }
  };

  void backfillAll(db, config, provider)
    .catch((error: unknown) => {
      ingestErrors.set("backfill", error instanceof Error ? error.message : String(error));
    })
    .finally(() => {
      void tick().catch((error: unknown) => {
        ingestErrors.set("scheduler", error instanceof Error ? error.message : String(error));
      });
    });
  const timer = setInterval(() => {
    void tick().catch((error: unknown) => {
      ingestErrors.set("scheduler", error instanceof Error ? error.message : String(error));
    });
  }, config.pollIntervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

async function pollFomc(db: Db): Promise<void> {
  const decisions = await fetchRecentFomc();
  for (const decision of decisions) {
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
}

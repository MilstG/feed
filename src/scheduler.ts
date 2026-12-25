import { DateTime } from "luxon";
import type { AppConfig } from "./config.js";
import { createTradingEconomicsProvider } from "./consensus.js";
import type { Db } from "./db.js";
import { ZONE, atNewYork } from "./domain.js";
import { lastH41ReleaseMs } from "./fred-boards.js";
import {
  backfillAll,
  clearIngestError,
  clearReconcileTimers,
  ingestErrors,
  ingestRelease,
  pollFedSpeeches,
  pollFomcMeeting,
  pollFomcMinutesMeeting,
  pollHousingBoard,
  pollLiquidityBoard,
  pollMarketRates,
  pollTreasuryAuctions,
  pollVixBoard,
  prefetchConsensus,
  recordIngestError,
  refreshCalendars,
} from "./ingest.js";
import { pollMacroMonitor } from "./macro-monitor.js";
import { evaluateOpsAlerts } from "./ops-alerts.js";
import { processDueWebhookRetries } from "./server.js";
import { getFomc, getFomcMinutes, getPrint, listCalendar, listFredSnapshotMeta, type StoredCalendarEntry } from "./store.js";

const PRE_WINDOW_MS = 2_000;
const BURST_DURATION_MS = 60_000;
const FAST_DURATION_MS = 5 * 60_000;
const RECOVERY_DURATION_MS = 6 * 60 * 60_000;
const FAST_INTERVAL_MS = 3_000;
const MEDIUM_INTERVAL_MS = 15_000;
const RECOVERY_INTERVAL_MS = 120_000;
const FRED_BOARD_INTERVAL_MS = 6 * 60 * 60_000;
const FRED_BOARD_RETRY_MS = 30 * 60_000;
const H41_RETRY_WINDOW_MS = 2 * 60 * 60_000;
const H41_RETRY_INTERVAL_MS = 15 * 60_000;

export interface SchedulerSnapshot {
  running: boolean;
  calendar_day: string;
  active_snipers: string[];
  in_flight: string[];
  today_releases_count: number;
  last_tick_at: string | null;
  last_calendar_refresh_at: string | null;
  last_consensus_prefetch: string | null;
  last_speeches_poll_at: string | null;
  backfill_status: "idle" | "running" | "done" | "error";
  backfill_completed_at: string | null;
}

const state = {
  running: false,
  calendarDay: "",
  activeSnipers: new Set<string>(),
  inFlight: new Set<string>(),
  todayReleasesCount: 0,
  lastTickAt: null as string | null,
  lastCalendarRefreshAt: null as string | null,
  lastConsensusPrefetch: null as string | null,
  lastSpeechesPollAt: null as string | null,
  backfillStatus: "idle" as "idle" | "running" | "done" | "error",
  backfillCompletedAt: null as string | null,
};

export function schedulerStatus(): SchedulerSnapshot {
  return {
    running: state.running,
    calendar_day: state.calendarDay,
    active_snipers: [...state.activeSnipers],
    in_flight: [...state.inFlight],
    today_releases_count: state.todayReleasesCount,
    last_tick_at: state.lastTickAt,
    last_calendar_refresh_at: state.lastCalendarRefreshAt,
    last_consensus_prefetch: state.lastConsensusPrefetch,
    last_speeches_poll_at: state.lastSpeechesPollAt,
    backfill_status: state.backfillStatus,
    backfill_completed_at: state.backfillCompletedAt,
  };
}

/**
 * Computes the adaptive polling delay (in ms) for a release given elapsed ms
 * since its scheduled ET release instant. Returns null outside the active window.
 *
 * - T-2s .. T+60s:   burstIntervalMs (default 1000ms)
 * - T+60s .. T+5m:   3000ms
 * - T+5m .. T+window: 15000ms
 * - T+window .. T+6h: 120000ms (recovery mode so delayed releases / FOMC never wait until tomorrow)
 */
export function nextPollDelayMs(
  msSinceRelease: number,
  config: Pick<AppConfig, "burstIntervalMs" | "pollWindowMinutes">,
): number | null {
  if (msSinceRelease < -PRE_WINDOW_MS) return null;
  if (msSinceRelease >= RECOVERY_DURATION_MS) return null;
  if (msSinceRelease < BURST_DURATION_MS) return config.burstIntervalMs;
  if (msSinceRelease < FAST_DURATION_MS) return FAST_INTERVAL_MS;
  const primaryWindowMs = Math.max(FAST_DURATION_MS, config.pollWindowMinutes * 60_000);
  if (msSinceRelease < primaryWindowMs) return MEDIUM_INTERVAL_MS;
  return RECOVERY_INTERVAL_MS;
}

export function startScheduler(db: Db, config: AppConfig): () => void {
  const provider = createTradingEconomicsProvider(config);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let calendarRefreshing = false;
  let todayEntries: StoredCalendarEntry[] = [];

  state.running = true;
  state.inFlight.clear();
  const inFlight = state.inFlight;
  const nextPollAt = new Map<string, number>();
  const prefetchedSlots = new Set<string>();
  let lastLiquidityH41TriggerMs = 0;

  const scheduleNext = (delayMs: number) => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      void tick().catch((error: unknown) => {
        recordIngestError("scheduler", error);
      });
    }, Math.max(250, delayMs));
    timer.unref?.();
  };

  const tick = async () => {
    if (stopped) return;
    const now = DateTime.now().setZone(ZONE);
    const nowMs = now.toMillis();
    const day = now.toISODate() ?? "";
    state.lastTickAt = new Date().toISOString();

    // Daily calendar refresh in America/New_York
    if (day && day !== state.calendarDay && !calendarRefreshing) {
      calendarRefreshing = true;
      try {
        await refreshCalendars(db);
        state.calendarDay = day;
        state.lastCalendarRefreshAt = new Date().toISOString();
        for (const k of [...nextPollAt.keys()]) {
          if (!k.startsWith("fred:")) nextPollAt.delete(k);
        }
        prefetchedSlots.clear();
        clearIngestError("calendar");
      } catch (error) {
        recordIngestError("calendar", error);
      } finally {
        calendarRefreshing = false;
      }
    }

    if (day) {
      todayEntries = await listCalendar(db, day, day).catch(() => todayEntries);
      state.todayReleasesCount = todayEntries.length;
    }

    let earliestNextTick = 30_000;
    state.activeSnipers.clear();

    // Poll Fed speeches RSS every 5 minutes (lightweight XML feed)
    const speechKey = "fed:speeches";
    const speechAllowedAt = nextPollAt.get(speechKey) ?? 0;
    if (!inFlight.has(speechKey) && nowMs >= speechAllowedAt) {
      inFlight.add(speechKey);
      nextPollAt.set(speechKey, nowMs + 5 * 60_000);
      void pollFedSpeeches(db, true)
        .then(() => {
          state.lastSpeechesPollAt = new Date().toISOString();
        })
        .catch((error: unknown) => {
          recordIngestError("speeches", error);
        })
        .finally(() => {
          inFlight.delete(speechKey);
        });
    }

    // Poll US Treasury auctions every 15 minutes
    const treasuryKey = "treasury:auctions";
    if (!inFlight.has(treasuryKey) && nowMs >= (nextPollAt.get(treasuryKey) ?? 0)) {
      inFlight.add(treasuryKey);
      nextPollAt.set(treasuryKey, nowMs + 15 * 60_000);
      void pollTreasuryAuctions(db, true)
        .catch((error: unknown) => {
          recordIngestError("treasury", error);
        })
        .finally(() => {
          inFlight.delete(treasuryKey);
        });
    }

    // Poll daily Treasury yield curve & breakevens every 30 minutes
    const ratesKey = "treasury:rates";
    if (!inFlight.has(ratesKey) && nowMs >= (nextPollAt.get(ratesKey) ?? 0)) {
      inFlight.add(ratesKey);
      nextPollAt.set(ratesKey, nowMs + 30 * 60_000);
      void pollMarketRates(db, config)
        .catch((error: unknown) => {
          recordIngestError("rates", error);
        })
        .finally(() => {
          inFlight.delete(ratesKey);
        });
    }

    // Poll FRED macro boards (housing, liquidity, vix) every 6h + Thu 16:45 ET H.4.1 release trigger
    if (config.fredApiKey) {
      const housingKey = "fred:housing";
      if (!inFlight.has(housingKey) && nowMs >= (nextPollAt.get(housingKey) ?? 0)) {
        inFlight.add(housingKey);
        nextPollAt.set(housingKey, nowMs + FRED_BOARD_INTERVAL_MS);
        void pollHousingBoard(db, config, { emitEvents: true })
          .catch((error: unknown) => {
            recordIngestError("housing", error);
            nextPollAt.set(housingKey, Date.now() + FRED_BOARD_RETRY_MS);
          })
          .finally(() => {
            inFlight.delete(housingKey);
          });
      }

      const liqKey = "fred:liquidity";
      const h41Ms = lastH41ReleaseMs(nowMs);
      if (nowMs >= h41Ms && lastLiquidityH41TriggerMs < h41Ms) {
        lastLiquidityH41TriggerMs = nowMs;
        nextPollAt.set(liqKey, nowMs);
      }
      if (!inFlight.has(liqKey) && nowMs >= (nextPollAt.get(liqKey) ?? 0)) {
        inFlight.add(liqKey);
        nextPollAt.set(liqKey, nowMs + FRED_BOARD_INTERVAL_MS);
        void pollLiquidityBoard(db, config, { emitEvents: true })
          .then((res) => {
            // If H.4.1 just passed and FRED hasn't published the new week yet, retry every 15m for up to 2h
            const afterH41 = Date.now() - h41Ms;
            if (!res.changed && afterH41 >= 0 && afterH41 < H41_RETRY_WINDOW_MS) {
              nextPollAt.set(liqKey, Date.now() + H41_RETRY_INTERVAL_MS);
            }
          })
          .catch((error: unknown) => {
            recordIngestError("liquidity", error);
            nextPollAt.set(liqKey, Date.now() + FRED_BOARD_RETRY_MS);
          })
          .finally(() => {
            inFlight.delete(liqKey);
          });
      }

      const vixKey = "fred:vix";
      if (!inFlight.has(vixKey) && nowMs >= (nextPollAt.get(vixKey) ?? 0)) {
        inFlight.add(vixKey);
        nextPollAt.set(vixKey, nowMs + FRED_BOARD_INTERVAL_MS);
        void pollVixBoard(db, config, { emitEvents: true })
          .catch((error: unknown) => {
            recordIngestError("vix", error);
            nextPollAt.set(vixKey, Date.now() + FRED_BOARD_RETRY_MS);
          })
          .finally(() => {
            inFlight.delete(vixKey);
          });
      }
    }

    // Drain durable Postgres webhook retry queue every 5 seconds
    const retryKey = "webhooks:retries";
    if (config.webhookSecret && !inFlight.has(retryKey) && nowMs >= (nextPollAt.get(retryKey) ?? 0)) {
      inFlight.add(retryKey);
      nextPollAt.set(retryKey, nowMs + 5_000);
      void processDueWebhookRetries(db, config.webhookSecret)
        .catch(() => undefined)
        .finally(() => {
          inFlight.delete(retryKey);
        });
    }

    // Probe external Corporate Filings service (macro.ts9.tools) every 60 seconds
    const macroMonKey = "macro:monitor";
    if (config.macroFilingsUrl && !inFlight.has(macroMonKey) && nowMs >= (nextPollAt.get(macroMonKey) ?? 0)) {
      inFlight.add(macroMonKey);
      nextPollAt.set(macroMonKey, nowMs + 60_000);
      void pollMacroMonitor(config)
        .catch(() => undefined)
        .finally(() => {
          inFlight.delete(macroMonKey);
        });
    }

    // Evaluate dead-man's switch & operational alerts every 2 minutes
    const opsKey = "ops:alerts";
    if (!inFlight.has(opsKey) && nowMs >= (nextPollAt.get(opsKey) ?? 0)) {
      inFlight.add(opsKey);
      nextPollAt.set(opsKey, nowMs + 2 * 60_000);
      void evaluateOpsAlerts(db, config, { now })
        .catch(() => undefined)
        .finally(() => {
          inFlight.delete(opsKey);
        });
    }

    for (const entry of todayEntries) {
      const scheduled = atNewYork(entry.date, entry.time);
      const scheduledMs = scheduled.toUTC().toMillis();
      const msSinceRelease = nowMs - scheduledMs;
      const key = `${entry.release}:${entry.period}`;

      // Pre-fetch consensus (free nowcasts + Trading Economics if configured) at T-60m and T-5m
      if (msSinceRelease < 0) {
        const minutesBefore = -msSinceRelease / 60_000;
        const slot =
          minutesBefore <= 5 ? `${day}:${entry.time}:5m` : minutesBefore <= 60 ? `${day}:${entry.time}:60m` : null;
        if (slot && !prefetchedSlots.has(slot)) {
          prefetchedSlots.add(slot);
          void prefetchConsensus(db, provider).then(() => {
            state.lastConsensusPrefetch = new Date().toISOString();
          });
        }
      }

      // If release is approaching soon, wake up right before T-2s
      if (msSinceRelease < -PRE_WINDOW_MS) {
        const msUntilStart = -PRE_WINDOW_MS - msSinceRelease;
        if (msUntilStart < earliestNextTick) earliestNextTick = msUntilStart;
        continue;
      }

      const delay = nextPollDelayMs(msSinceRelease, config);
      if (delay == null) continue;

      // Check if already captured before firing another poll
      const captured = await isEntryCaptured(db, entry);
      if (captured) continue;

      state.activeSnipers.add(key);

      const allowedAt = nextPollAt.get(key) ?? 0;
      if (inFlight.has(key) || nowMs < allowedAt) {
        const remaining = Math.max(250, allowedAt - nowMs);
        if (remaining < earliestNextTick) earliestNextTick = remaining;
        continue;
      }

      inFlight.add(key);
      nextPollAt.set(key, nowMs + delay);
      if (delay < earliestNextTick) earliestNextTick = delay;

      // Launch per-release poll concurrently so agencies never block each other
      void runEntryPoll(db, entry, scheduled.toUTC().toISO(), config, provider)
        .catch((error: unknown) => {
          recordIngestError(entry.release, error);
        })
        .finally(() => {
          inFlight.delete(key);
        });
    }

    scheduleNext(earliestNextTick);
  };

  state.backfillStatus = "running";
  if (config.macroFilingsUrl) {
    const macroMonKey = "macro:monitor";
    inFlight.add(macroMonKey);
    nextPollAt.set(macroMonKey, Date.now() + 60_000);
    void pollMacroMonitor(config)
      .catch(() => undefined)
      .finally(() => {
        inFlight.delete(macroMonKey);
      });
  }
  void backfillAll(db, config, provider)
    .then(() => {
      state.backfillStatus = "done";
      state.backfillCompletedAt = new Date().toISOString();
      clearIngestError("backfill");
    })
    .catch((error: unknown) => {
      state.backfillStatus = "error";
      recordIngestError("backfill", error);
    })
    .finally(() => {
      if (!stopped) {
        void listFredSnapshotMeta(db)
          .then((metas) => {
            const nowMs = Date.now();
            const h41Ms = lastH41ReleaseMs(nowMs);
            for (const m of metas) {
              const updatedMs = Date.parse(m.updated_at);
              if (!Number.isFinite(updatedMs)) continue;
              if (nowMs - updatedMs < FRED_BOARD_INTERVAL_MS) {
                nextPollAt.set(`fred:${m.board}`, updatedMs + FRED_BOARD_INTERVAL_MS);
              }
              if (m.board === "liquidity" && updatedMs >= h41Ms) {
                lastLiquidityH41TriggerMs = updatedMs;
              }
            }
            for (const board of ["housing", "liquidity", "vix"] as const) {
              if (ingestErrors.has(board)) {
                nextPollAt.set(`fred:${board}`, nowMs + FRED_BOARD_RETRY_MS);
                if (board === "liquidity") lastLiquidityH41TriggerMs = nowMs;
              }
            }
          })
          .catch(() => undefined)
          .finally(() => {
            if (!stopped) {
              void tick().catch((error: unknown) => {
                recordIngestError("scheduler", error);
              });
            }
          });
      }
    });

  return () => {
    stopped = true;
    state.running = false;
    if (timer) clearTimeout(timer);
    clearReconcileTimers();
    state.activeSnipers.clear();
    state.inFlight.clear();
  };
}

async function isEntryCaptured(db: Db, entry: StoredCalendarEntry): Promise<boolean> {
  if (entry.release === "fomc") {
    const existing = await getFomc(db, entry.date);
    if (!existing) return false;
    const isSep = entry.estimate === "sep";
    return !isSep || existing.sep != null;
  }
  if (entry.release === "fomc_minutes") {
    const existing = await getFomcMinutes(db, entry.period);
    return Boolean(existing);
  }
  const existing = await getPrint(db, entry.release, entry.period);
  if (!existing || existing.source === "seed") return false;
  if (entry.estimate && existing.estimate !== entry.estimate) return false;
  return true;
}

async function runEntryPoll(
  db: Db,
  entry: StoredCalendarEntry,
  scheduledIso: string | null,
  config: AppConfig,
  provider: ReturnType<typeof createTradingEconomicsProvider>,
): Promise<void> {
  if (entry.release === "fomc") {
    await pollFomcMeeting(db, entry.date, entry.estimate === "sep");
    clearIngestError("fomc");
    return;
  }
  if (entry.release === "fomc_minutes") {
    await pollFomcMinutesMeeting(db, entry.period);
    clearIngestError("fomc_minutes");
    return;
  }
  await ingestRelease(db, entry.release, config, provider, "poll", {
    targetPeriod: entry.period,
    scheduledAt: scheduledIso,
    estimate: entry.estimate,
  });
  clearIngestError(entry.release);
}

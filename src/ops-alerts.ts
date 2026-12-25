import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import type { AppConfig } from "./config.js";
import type { Db } from "./db.js";
import { ZONE, atNewYork } from "./domain.js";
import { listIngestErrorDetails } from "./ingest.js";
import { getMacroMonitorSnapshot } from "./macro-monitor.js";
import {
  getFomc,
  getFomcMinutes,
  getPrint,
  listCalendar,
  listConsensusForEntries,
  listOpsAlerts,
  resolveOpsAlert,
  upsertOpsAlert,
  type OpsAlertRecord,
  type StoredCalendarEntry,
} from "./store.js";

const TIER1_RELEASES = new Set(["cpi", "jobs", "pce", "gdp", "retail", "ppi"]);

export interface OpsAlertCheckResult {
  fired: OpsAlertRecord[];
  resolved: string[];
}

/**
 * Dead-man's switch & operational self-monitoring:
 * 1. Alerts if a scheduled release is still not captured T+5m..T+6h after its ET release time.
 * 2. Alerts if a Tier-1 release is within 30 minutes of release and has no consensus/nowcast cached.
 * 3. Alerts on active ingest errors.
 * Automatically resolves alerts once the condition clears, and optionally posts to OPS_WEBHOOK_URL.
 */
export async function evaluateOpsAlerts(
  db: Db,
  config: Pick<AppConfig, "opsWebhookUrl"> & Partial<Pick<AppConfig, "macroFilingsUrl">>,
  options?: { now?: DateTime; fetchImpl?: typeof fetch },
): Promise<OpsAlertCheckResult> {
  const now = (options?.now ?? DateTime.now()).setZone(ZONE);
  const nowMs = now.toMillis();
  const today = now.toISODate()!;
  const entries = await listCalendar(db, today, today);
  const consensusMap = await listConsensusForEntries(db, entries);

  const fired: OpsAlertRecord[] = [];
  const resolved: string[] = [];
  const activeLateKeys = new Set<string>();
  const activeMissingKeys = new Set<string>();

  for (const entry of entries) {
    const scheduled = atNewYork(entry.date, entry.time);
    const msSince = nowMs - scheduled.toUTC().toMillis();

    // 1. Late / missed release check (T+5m .. T+6h)
    const lateKey = `late_release:${entry.release}:${entry.period}`;
    if (msSince >= 5 * 60_000 && msSince <= 6 * 60 * 60_000) {
      const captured = await isCaptured(db, entry);
      if (!captured) {
        activeLateKeys.add(lateKey);
        const minsLate = Math.round(msSince / 60_000);
        const alert = await upsertOpsAlert(db, {
          id: randomUUID(),
          alert_key: lateKey,
          severity: "critical",
          area: entry.release,
          message: `${entry.name} (${entry.period}) still not captured ${minsLate}m after scheduled ${entry.time} ET release.`,
        });
        if (alert.newlyFired) {
          fired.push(alert.record);
          await dispatchOpsWebhook(config.opsWebhookUrl, alert.record, options?.fetchImpl);
        }
      } else {
        if (await resolveOpsAlert(db, lateKey)) resolved.push(lateKey);
      }
    }

    // 2. Missing consensus check 30m before a Tier-1 print
    if (TIER1_RELEASES.has(entry.release) && msSince < 0 && msSince >= -30 * 60_000) {
      const missingKey = `missing_consensus:${entry.release}:${entry.period}`;
      const cached = consensusMap.get(`${entry.release}:${entry.period}`);
      const hasConsensus = Boolean(cached && Object.keys(cached).length > 0);
      if (!hasConsensus) {
        activeMissingKeys.add(missingKey);
        const minsUntil = Math.max(1, Math.round(-msSince / 60_000));
        const alert = await upsertOpsAlert(db, {
          id: randomUUID(),
          alert_key: missingKey,
          severity: "warning",
          area: entry.release,
          message: `No consensus or nowcast cached for Tier-1 release ${entry.name} (${entry.period}) with ${minsUntil}m until ${entry.time} ET.`,
        });
        if (alert.newlyFired) {
          fired.push(alert.record);
          await dispatchOpsWebhook(config.opsWebhookUrl, alert.record, options?.fetchImpl);
        }
      } else {
        if (await resolveOpsAlert(db, missingKey)) resolved.push(missingKey);
      }
    }
  }

  // 3. Persistent ingest errors (count >= 3) and auto-resolve cleared ones
  const activeErrorKeys = new Set<string>();
  for (const err of listIngestErrorDetails()) {
    const errKey = `ingest_error:${err.key}`;
    activeErrorKeys.add(errKey);
    if (err.count < 3) continue;
    const alert = await upsertOpsAlert(db, {
      id: randomUUID(),
      alert_key: errKey,
      severity: "warning",
      area: err.key,
      message: `Repeated ingest failure (${err.count}x) for ${err.key}: ${err.message}`,
    });
    if (alert.newlyFired) {
      fired.push(alert.record);
      await dispatchOpsWebhook(config.opsWebhookUrl, alert.record, options?.fetchImpl);
    }
  }

  // 4. External Corporate Filings service (macro.ts9.tools) monitor alerts (>= 3 consecutive checks)
  const macroSnap = getMacroMonitorSnapshot(
    config.macroFilingsUrl !== undefined ? { macroFilingsUrl: config.macroFilingsUrl } : undefined,
  );
  const activeMacroKeys = new Set<string>();
  if (macroSnap.configured && macroSnap.checked_at) {
    for (const issue of macroSnap.issues) {
      activeMacroKeys.add(issue.key);
      if (issue.consecutive < 3) continue;
      const alert = await upsertOpsAlert(db, {
        id: randomUUID(),
        alert_key: issue.key,
        severity: issue.severity,
        area: `macro:${issue.lane}`,
        message: issue.message,
      });
      if (alert.newlyFired) {
        fired.push(alert.record);
        await dispatchOpsWebhook(config.opsWebhookUrl, alert.record, options?.fetchImpl);
      }
    }
  }

  const openAlerts = await listOpsAlerts(db, { activeOnly: true, limit: 100 });
  for (const open of openAlerts) {
    if (open.alert_key.startsWith("ingest_error:") && !activeErrorKeys.has(open.alert_key)) {
      if (await resolveOpsAlert(db, open.alert_key)) resolved.push(open.alert_key);
    } else if (open.alert_key.startsWith("missing_consensus:") && !activeMissingKeys.has(open.alert_key)) {
      if (await resolveOpsAlert(db, open.alert_key)) resolved.push(open.alert_key);
    } else if (open.alert_key.startsWith("late_release:") && !activeLateKeys.has(open.alert_key)) {
      if (await resolveOpsAlert(db, open.alert_key)) resolved.push(open.alert_key);
    } else if (open.alert_key.startsWith("macro_service:") && (macroSnap.checked_at || !macroSnap.configured) && !activeMacroKeys.has(open.alert_key)) {
      if (await resolveOpsAlert(db, open.alert_key)) resolved.push(open.alert_key);
    }
  }

  return { fired, resolved };
}

async function isCaptured(db: Db, entry: StoredCalendarEntry): Promise<boolean> {
  if (entry.release === "fomc") return Boolean(await getFomc(db, entry.date));
  if (entry.release === "fomc_minutes") return Boolean(await getFomcMinutes(db, entry.period));
  const print = await getPrint(db, entry.release, entry.period);
  if (!print || print.source === "seed") return false;
  if (entry.estimate && print.estimate !== entry.estimate) return false;
  return true;
}

async function dispatchOpsWebhook(
  url: string,
  alert: OpsAlertRecord,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  if (!url) return;
  try {
    const isDiscord = /discord\.com\/api\/webhooks\//i.test(url);
    const isSlack = /hooks\.slack\.com\//i.test(url);
    const body = isDiscord
      ? JSON.stringify({
          username: "US Macro Feed Ops",
          embeds: [
            {
              title: `[${alert.severity.toUpperCase()}] ${alert.area}`,
              description: alert.message,
              color: alert.severity === "critical" ? 0xef4444 : 0xf59e0b,
              timestamp: alert.fired_at,
            },
          ],
        })
      : isSlack
        ? JSON.stringify({
            text: `*[${alert.severity.toUpperCase()}] ${alert.area}*: ${alert.message}`,
          })
        : JSON.stringify({ type: "ops_alert", alert });

    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "us-macro-feed/1.0" },
      body,
      signal: AbortSignal.timeout(8_000),
    });
    await res.body?.cancel();
  } catch {
    // Ops webhook is best-effort; never crash the scheduler
  }
}

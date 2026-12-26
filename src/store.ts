import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { appRoot, type Db } from "./db.js";
import {
  RELEASES,
  atNewYork,
  calendarId,
  comparePeriods,
  isPrintRelease,
  previousPeriod,
  roundTo,
  ruleCalendar,
  type ReleaseDef,
} from "./domain.js";
import {
  formatFomcMinutesHeadline,
  type FedSpeechRecord,
  type FomcMinutesRecord,
} from "./fed-extra.js";
import { computeSepDeltas, diffFomcStatements, type FomcStatementDiff, type SepDeltas } from "./fomc-diff.js";
import type { FeedEvent } from "./events.js";
import { deriveBlsRelease, type Actuals, type CalendarEntry, type SepMedians } from "./parsers.js";
import { formatAuctionHeadline, type MarketRateRecord, type TreasuryAuctionRecord } from "./treasury.js";

export interface MetricValue {
  actual: number | null;
  consensus: number | null;
  prior: number | null;
  revised_prior: number | null;
  surprise: number | null;
  revision: number | null;
  unit: string;
}

export interface PrintRecord {
  release: string;
  name: string;
  agency: string;
  period: string;
  headline: string;
  released_at: string | null;
  captured_at: string | null;
  scheduled_at: string | null;
  lag_ms: number | null;
  source: string;
  source_url: string | null;
  estimate: string | null;
  detail: Record<string, unknown>;
  metrics: Record<string, MetricValue>;
}

export interface StoredCalendarEntry {
  release: string;
  name: string;
  period: string;
  date: string;
  time: string;
  timezone: "America/New_York";
  scheduled_at: string | null;
  agency: string;
  estimate: string | null;
  source_url: string | null;
}

export interface FomcRecord {
  meeting_date: string;
  headline?: string;
  target_low: number | null;
  target_high: number | null;
  change_bps: number | null;
  vote_for: number | null;
  vote_against: number | null;
  dissents: string[];
  statement_url: string | null;
  statement_text?: string | null;
  statement_diff?: FomcStatementDiff | null;
  sep: unknown;
  sep_deltas?: SepDeltas | null;
  released_at: string | null;
  captured_at?: string | null;
  lag_ms?: number | null;
  source_url: string | null;
}

interface SeedFile {
  bls_observations: Array<{ series: string; period: string; value: number }>;
  prints: Array<{
    release: string;
    period: string;
    source: string;
    source_url: string | null;
    released_at: string | null;
    estimate: string | null;
    detail?: Record<string, unknown>;
    metrics: Record<string, number>;
  }>;
  fomc: FomcRecord[];
  calendar: CalendarEntry[];
}

export async function seedIfEmpty(db: Db): Promise<void> {
  const existing = await db.query<{ count: string }>("select count(*)::text as count from release_prints");
  if (Number(existing[0]?.count ?? 0) > 0) {
    await ensureRuleCalendar(db);
    return;
  }
  const seed = JSON.parse(await readFile(join(appRoot(), "data", "seed.json"), "utf8")) as SeedFile;
  const byRelease = new Map<string, Array<{ series: string; period: string; value: number }>>();
  for (const observation of seed.bls_observations) {
    const release = blsReleaseForSeries(observation.series);
    if (!release) continue;
    const rows = byRelease.get(release) ?? [];
    rows.push(observation);
    byRelease.set(release, rows);
  }
  for (const [release, observations] of byRelease) {
    const actuals = deriveBlsRelease(release, observations).map((row) => ({
      ...row,
      source: "seed",
      sourceUrl: "https://api.bls.gov/publicAPI/v2/timeseries/data/",
    }));
    await replaceHistory(db, release, actuals);
  }
  const manual = new Map<string, Actuals[]>();
  for (const print of seed.prints) {
    const rows = manual.get(print.release) ?? [];
    rows.push({
      period: print.period,
      values: print.metrics,
      estimate: print.estimate,
      detail: print.detail ?? {},
      sourceUrl: print.source_url,
      releasedAt: print.released_at,
    });
    manual.set(print.release, rows);
  }
  for (const [release, rows] of manual) {
    await replaceHistory(db, release, rows, "seed");
  }
  for (const decision of seed.fomc) await upsertFomc(db, decision);
  await upsertCalendar(db, seed.calendar);
  await ensureRuleCalendar(db);
}

function blsReleaseForSeries(series: string): string | null {
  if (series.startsWith("CU")) return "cpi";
  if (series.startsWith("CES") || series.startsWith("LNS")) return "jobs";
  if (series.startsWith("WP")) return "ppi";
  if (series.startsWith("JTS")) return "jolts";
  if (series.startsWith("CI")) return "eci";
  return null;
}

export async function ensureRuleCalendar(db: Db, from = "2026-01-01", to = "2027-06-30"): Promise<void> {
  await upsertCalendar(db, ruleCalendar(from, to));
}

export async function upsertCalendar(db: Db, entries: CalendarEntry[]): Promise<void> {
  for (const entry of entries) {
    await db.query(
      `insert into calendar_entries (id, release_id, period, release_date, release_time, agency, estimate, source_url)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (id) do update set
         period = excluded.period,
         release_time = excluded.release_time,
         agency = excluded.agency,
         estimate = excluded.estimate,
         source_url = excluded.source_url`,
      [
        calendarId(entry.release, entry.period, entry.date),
        entry.release,
        entry.period,
        entry.date,
        entry.time,
        entry.agency,
        entry.estimate,
        entry.sourceUrl ?? null,
      ],
    );
  }
}

export async function listCalendar(db: Db, from: string, to: string): Promise<StoredCalendarEntry[]> {
  const rows = await db.query<{
    release_id: string;
    period: string;
    release_date: string;
    release_time: string;
    agency: string;
    estimate: string | null;
    source_url: string | null;
  }>(
    `select release_id, period, release_date, release_time, agency, estimate, source_url
     from calendar_entries
     where release_date >= $1 and release_date <= $2
     order by release_date, release_time, release_id`,
    [from, to],
  );
  return rows.map((row) => {
    const time = row.release_time.slice(0, 5);
    let scheduledAt: string | null = null;
    try {
      scheduledAt = atNewYork(row.release_date, time).toUTC().toISO();
    } catch {
      scheduledAt = null;
    }
    return {
      release: row.release_id,
      name: RELEASES[row.release_id]?.name ?? row.release_id,
      period: row.period,
      date: row.release_date,
      time,
      timezone: "America/New_York",
      scheduled_at: scheduledAt,
      agency: row.agency,
      estimate: row.estimate,
      source_url: row.source_url,
    };
  });
}

interface HistoryRow extends Actuals {
  source?: string;
  sourceUrl?: string | null;
  releasedAt?: string | null;
}

export async function replaceHistory(db: Db, release: string, rows: HistoryRow[], source = "official"): Promise<void> {
  const ordered = [...rows].sort((a, b) => comparePeriods(a.period, b.period));
  const byPeriod = new Map(ordered.map((r) => [r.period, r]));
  const definition = RELEASES[release];
  if (!definition) return;
  await db.tx(async (query) => {
    for (const row of ordered) {
      const priorPeriod = previousPeriod(row.period);
      const priorRow = priorPeriod ? byPeriod.get(priorPeriod) : undefined;
      await writePrint(query, release, definition, row, priorRow?.values ?? {}, source);
    }
  });
}

async function writePrint(
  query: Db["query"],
  release: string,
  definition: ReleaseDef,
  row: HistoryRow,
  priorValues: Record<string, number>,
  fallbackSource: string,
): Promise<void> {
  await query(
    `insert into release_prints (release_id, period, released_at, source, source_url, estimate, detail)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb)
     on conflict (release_id, period) do update set
       released_at = coalesce(release_prints.released_at, excluded.released_at),
       source = excluded.source,
       source_url = coalesce(excluded.source_url, release_prints.source_url),
       estimate = coalesce(excluded.estimate, release_prints.estimate),
       detail = release_prints.detail || excluded.detail`,
    [
      release,
      row.period,
      row.releasedAt ?? null,
      row.source ?? fallbackSource,
      row.sourceUrl ?? null,
      row.estimate ?? null,
      JSON.stringify(row.detail ?? {}),
    ],
  );
  for (const [metric, actual] of Object.entries(row.values)) {
    const unit = definition.metrics[metric]?.unit ?? "number";
    const prior = priorValues[metric] ?? null;
    await query(
      `insert into print_metrics (release_id, period, metric, actual, consensus, prior, revised_prior, unit)
       values ($1, $2, $3, $4, null, $5, null, $6)
       on conflict (release_id, period, metric) do update set
         actual = excluded.actual,
         prior = coalesce(print_metrics.prior, excluded.prior),
         unit = excluded.unit`,
      [release, row.period, metric, actual, prior, unit],
    );
  }
}

export interface PublishResult {
  created: boolean;
  revised: boolean;
  changed: boolean;
  print: PrintRecord | null;
}

export interface CaptureMeta {
  capturedAt?: string | null;
  scheduledAt?: string | null;
  lagMs?: number | null;
}

export async function publishLatest(
  db: Db,
  release: string,
  rows: HistoryRow[],
  source: string,
  meta?: CaptureMeta,
): Promise<PublishResult> {
  const ordered = [...rows].sort((a, b) => comparePeriods(a.period, b.period));
  const latest = ordered.at(-1);
  const definition = RELEASES[release];
  if (!latest || !definition) return { created: false, revised: false, changed: false, print: null };
  const previous = ordered.at(-2);
  return db.tx(async (query) => {
    const storedLatest = await query<{ period: string; estimate: string | null }>(
      "select period, estimate from release_prints where release_id = $1 order by period desc limit 1",
      [release],
    );
    const already = storedLatest[0]?.period === latest.period;
    const estimateChanged = Boolean(already && latest.estimate && storedLatest[0]?.estimate !== latest.estimate);
    const priorPeriod = previous?.period ?? previousPeriod(latest.period);
    const storedPrevious = priorPeriod ? await metricMap(query, release, priorPeriod) : {};
    let revised = false;
    if (!already && previous) {
      for (const [metric, value] of Object.entries(previous.values)) {
        const current = storedPrevious[metric];
        if (current != null && current !== value) {
          revised = true;
          await query(
            `update print_metrics set actual = $4
             where release_id = $1 and period = $2 and metric = $3`,
            [release, previous.period, metric, value],
          );
        }
      }
    }
    const existingLatest = already ? await metricMap(query, release, latest.period) : {};
    let changed = !already || estimateChanged;
    if (already) {
      for (const [metric, value] of Object.entries(latest.values)) {
        if (existingLatest[metric] !== value) changed = true;
      }
    }
    const capturedAt = meta?.capturedAt ?? new Date().toISOString();
    const scheduledAt = meta?.scheduledAt ?? null;
    const lagMs = meta?.lagMs ?? (scheduledAt ? Math.max(0, Math.round(Date.parse(capturedAt) - Date.parse(scheduledAt))) : null);
    await query(
      `insert into release_prints (release_id, period, released_at, captured_at, scheduled_at, lag_ms, source, source_url, estimate, detail)
       values ($1, $2, coalesce($3::timestamptz, now()), $4::timestamptz, $5::timestamptz, $6, $7, $8, $9, $10::jsonb)
       on conflict (release_id, period) do update set
         released_at = case when $11 then coalesce(excluded.released_at, now()) else coalesce(release_prints.released_at, excluded.released_at) end,
         captured_at = case when $11 then excluded.captured_at else coalesce(release_prints.captured_at, excluded.captured_at) end,
         scheduled_at = case when $11 then excluded.scheduled_at else coalesce(release_prints.scheduled_at, excluded.scheduled_at) end,
         lag_ms = case when $11 then excluded.lag_ms else coalesce(release_prints.lag_ms, excluded.lag_ms) end,
         source = excluded.source,
         source_url = coalesce(excluded.source_url, release_prints.source_url),
         estimate = coalesce(excluded.estimate, release_prints.estimate),
         detail = release_prints.detail || excluded.detail`,
      [
        release,
        latest.period,
        latest.releasedAt ?? null,
        capturedAt,
        scheduledAt,
        lagMs,
        source,
        latest.sourceUrl ?? null,
        latest.estimate ?? null,
        JSON.stringify(latest.detail ?? {}),
        estimateChanged,
      ],
    );
    const cachedConsensus = await loadConsensusForPeriod(query, release, latest.period);
    for (const [metric, actual] of Object.entries(latest.values)) {
      const unit = definition.metrics[metric]?.unit ?? "number";
      const prior = already ? null : (storedPrevious[metric] ?? previous?.values[metric] ?? null);
      const revisedPrior =
        !already && previous && storedPrevious[metric] != null && storedPrevious[metric] !== previous.values[metric]
          ? previous.values[metric]
          : null;
      const consensus = cachedConsensus[metric] ?? null;
      await query(
        `insert into print_metrics (release_id, period, metric, actual, consensus, prior, revised_prior, unit)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (release_id, period, metric) do update set
           actual = excluded.actual,
           consensus = coalesce(print_metrics.consensus, excluded.consensus),
           prior = coalesce(print_metrics.prior, excluded.prior),
           revised_prior = coalesce(excluded.revised_prior, print_metrics.revised_prior)`,
        [release, latest.period, metric, actual, consensus, prior, revisedPrior, unit],
      );
    }
    const print = await readPrint(query, release, latest.period);
    return { created: !already, revised, changed, print };
  });
}

async function loadConsensusForPeriod(
  query: Db["query"],
  release: string,
  period: string,
): Promise<Record<string, number>> {
  const map: Record<string, number> = {};
  const cached = await query<{ metric: string; value: number }>(
    "select metric, value from consensus_cache where release_id = $1 and period = $2",
    [release, period],
  );
  for (const row of cached) map[row.metric] = Number(row.value);
  const overrides = await query<{ metric: string; value: number }>(
    "select metric, value from consensus_overrides where release_id = $1 and period = $2",
    [release, period],
  );
  for (const row of overrides) map[row.metric] = Number(row.value);
  return map;
}

async function metricMap(query: Db["query"], release: string, period: string): Promise<Record<string, number>> {
  const rows = await query<{ metric: string; actual: number | null }>(
    "select metric, actual from print_metrics where release_id = $1 and period = $2",
    [release, period],
  );
  const map: Record<string, number> = {};
  for (const row of rows) if (row.actual != null) map[row.metric] = Number(row.actual);
  return map;
}

export async function applyConsensus(
  db: Db,
  points: Array<{ release: string; period: string; metric: string; consensus: number }>,
  source = "trading-economics",
): Promise<void> {
  for (const point of points) {
    const conflictGuard = source === "nowcast" ? "\n         where consensus_cache.source = 'nowcast'" : "";
    await db.query(
      `insert into consensus_cache (release_id, period, metric, value, source, updated_at)
       values ($1, $2, $3, $4, $5, now())
       on conflict (release_id, period, metric) do update set
         value = excluded.value,
         source = excluded.source,
         updated_at = now()${conflictGuard}`,
      [point.release, point.period, point.metric, point.consensus, source],
    );
    const override = await db.query(
      "select 1 from consensus_overrides where release_id = $1 and period = $2 and metric = $3",
      [point.release, point.period, point.metric],
    );
    if (override.length) continue;
    if (source === "nowcast") {
      await db.query(
        `update print_metrics set consensus = $4
         where release_id = $1 and period = $2 and metric = $3
           and (
             consensus is null
             or exists (
               select 1 from consensus_cache c
               where c.release_id = $1 and c.period = $2 and c.metric = $3 and c.source = 'nowcast'
             )
           )`,
        [point.release, point.period, point.metric, point.consensus],
      );
    } else {
      await db.query(
        `update print_metrics set consensus = $4
         where release_id = $1 and period = $2 and metric = $3 and consensus is null`,
        [point.release, point.period, point.metric, point.consensus],
      );
    }
  }
}

export async function setConsensus(
  db: Db,
  release: string,
  period: string,
  metrics: Record<string, number>,
): Promise<PrintRecord | null> {
  if (!isPrintRelease(release)) return null;
  for (const [metric, value] of Object.entries(metrics)) {
    if (!RELEASES[release].metrics[metric]) continue;
    await db.query(
      `insert into consensus_overrides (release_id, period, metric, value, updated_at)
       values ($1, $2, $3, $4, now())
       on conflict (release_id, period, metric) do update set value = excluded.value, updated_at = now()`,
      [release, period, metric, value],
    );
    await db.query(
      `update print_metrics set consensus = $4 where release_id = $1 and period = $2 and metric = $3`,
      [release, period, metric, value],
    );
  }
  return getPrint(db, release, period);
}

export async function getPrint(db: Db, release: string, period: string): Promise<PrintRecord | null> {
  return readPrint(db.query.bind(db), release, period);
}

export async function listPrints(db: Db, release: string, limit: number, since?: string): Promise<PrintRecord[]> {
  const clamped = Math.min(5000, Math.max(1, limit));
  let periods: Array<{ period: string }>;
  if (since) {
    const sinceDay = since.slice(0, 10);
    const sinceMonth = since.slice(0, 7);
    const monthNum = Number(since.slice(5, 7));
    const sinceQuarter = `${since.slice(0, 4)}-Q${Math.floor((Math.max(1, monthNum) - 1) / 3) + 1}`;
    periods = await db.query<{ period: string }>(
      `select period from release_prints
       where release_id = $1 and (
         (length(period) = 10 and period >= $2) or
         (period like '____-Q_' and period >= $4) or
         (length(period) = 7 and period not like '____-Q_' and period >= $3)
       )
       order by period desc limit $5`,
      [release, sinceDay, sinceMonth, sinceQuarter, clamped],
    );
  } else {
    periods = await db.query<{ period: string }>(
      "select period from release_prints where release_id = $1 order by period desc limit $2",
      [release, clamped],
    );
  }
  const prints: PrintRecord[] = [];
  for (const row of periods) {
    const print = await getPrint(db, release, row.period);
    if (print) prints.push(print);
  }
  return prints;
}

export async function latestPrints(db: Db): Promise<PrintRecord[]> {
  const rows = await db.query<{ release_id: string; period: string }>(
    `select release_id, max(period) as period from release_prints group by release_id order by release_id`,
  );
  const prints: PrintRecord[] = [];
  for (const row of rows) {
    const print = await getPrint(db, row.release_id, row.period);
    if (print) prints.push(print);
  }
  return prints;
}

async function readPrint(query: Db["query"], release: string, period: string): Promise<PrintRecord | null> {
  const headers = await query<{
    released_at: Date | string | null;
    captured_at: Date | string | null;
    scheduled_at: Date | string | null;
    lag_ms: number | null;
    source: string;
    source_url: string | null;
    estimate: string | null;
    detail: Record<string, unknown> | string;
  }>(
    "select released_at, captured_at, scheduled_at, lag_ms, source, source_url, estimate, detail from release_prints where release_id = $1 and period = $2",
    [release, period],
  );
  const header = headers[0];
  if (!header) return null;
  const metrics = await query<{
    metric: string;
    actual: number | null;
    consensus: number | null;
    prior: number | null;
    revised_prior: number | null;
    unit: string;
  }>("select metric, actual, consensus, prior, revised_prior, unit from print_metrics where release_id = $1 and period = $2 order by metric", [
    release,
    period,
  ]);
  const definition = RELEASES[release];
  const detail = typeof header.detail === "string" ? (JSON.parse(header.detail) as Record<string, unknown>) : header.detail ?? {};
  const metricMap: Record<string, MetricValue> = Object.fromEntries(
    metrics.map((metric) => {
      const actual = num(metric.actual);
      const consensus = num(metric.consensus);
      const prior = num(metric.prior);
      const revised_prior = num(metric.revised_prior);
      const surprise = actual != null && consensus != null ? roundTo(actual - consensus, 4) : null;
      const revision = revised_prior != null && prior != null ? roundTo(revised_prior - prior, 4) : null;
      return [
        metric.metric,
        {
          actual,
          consensus,
          prior,
          revised_prior,
          surprise,
          revision,
          unit: metric.unit,
        },
      ];
    }),
  );
  const record: PrintRecord = {
    release,
    name: definition?.name ?? release,
    agency: definition?.agency ?? "",
    period,
    headline: "",
    released_at: header.released_at ? new Date(header.released_at).toISOString() : null,
    captured_at: header.captured_at ? new Date(header.captured_at).toISOString() : null,
    scheduled_at: header.scheduled_at ? new Date(header.scheduled_at).toISOString() : null,
    lag_ms: header.lag_ms == null ? null : Number(header.lag_ms),
    source: header.source,
    source_url: header.source_url,
    estimate: header.estimate,
    detail,
    metrics: metricMap,
  };
  record.headline = formatPrintHeadline(record);
  return record;
}

export function formatPrintHeadline(print: Pick<PrintRecord, "name" | "period" | "metrics" | "estimate">): string {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(print.metrics)) {
    if (val.actual == null) continue;
    const unit = val.unit === "pct" ? "%" : val.unit === "thousands" ? "k" : "";
    let segment = `${key} ${val.actual}${unit}`;
    if (val.consensus != null) {
      const diff = val.surprise ?? roundTo(val.actual - val.consensus, 4);
      const sign = diff > 0 ? "+" : "";
      segment += ` (est ${val.consensus}${unit}, ${sign}${diff}${unit})`;
    }
    parts.push(segment);
  }
  const est = print.estimate ? ` [${print.estimate}]` : "";
  return `${print.name}${est} ${print.period}: ${parts.join(", ") || "no metrics"}`;
}

export function formatFomcHeadline(fomc: Pick<FomcRecord, "meeting_date" | "target_low" | "target_high" | "change_bps" | "vote_for" | "vote_against" | "sep">): string {
  const action =
    fomc.change_bps == null
      ? "decision"
      : fomc.change_bps === 0
        ? "holds"
        : fomc.change_bps > 0
          ? `hikes +${fomc.change_bps}bps`
          : `cuts ${fomc.change_bps}bps`;
  const range = fomc.target_low != null && fomc.target_high != null ? ` to ${fomc.target_low}-${fomc.target_high}%` : "";
  const vote = fomc.vote_for != null && fomc.vote_against != null ? ` (${fomc.vote_for}-${fomc.vote_against})` : "";
  const sep = fomc.sep ? " + SEP" : "";
  return `FOMC ${fomc.meeting_date}: ${action}${range}${vote}${sep}`;
}

function num(value: number | null): number | null {
  return value == null ? null : Number(value);
}

export async function upsertFomc(db: Db, decision: FomcRecord): Promise<FomcRecord> {
  let statementDiff = decision.statement_diff ?? null;
  let sepDeltas = decision.sep_deltas ?? null;

  if (decision.statement_text && !statementDiff) {
    const priorRows = await db.query<{ meeting_date: string; statement_text: string | null }>(
      "select meeting_date, statement_text from fomc_decisions where meeting_date < $1 and statement_text is not null order by meeting_date desc limit 1",
      [decision.meeting_date],
    );
    if (priorRows[0]?.statement_text) {
      statementDiff = diffFomcStatements(priorRows[0].meeting_date, priorRows[0].statement_text, decision.statement_text);
    }
  }

  if (decision.sep && !sepDeltas) {
    const priorSepRows = await db.query<{ meeting_date: string; sep: unknown }>(
      "select meeting_date, sep from fomc_decisions where meeting_date < $1 and sep is not null order by meeting_date desc limit 1",
      [decision.meeting_date],
    );
    if (priorSepRows[0]?.sep) {
      const priorSep = typeof priorSepRows[0].sep === "string" ? (JSON.parse(priorSepRows[0].sep) as SepMedians) : (priorSepRows[0].sep as SepMedians);
      sepDeltas = computeSepDeltas(priorSepRows[0].meeting_date, priorSep, decision.sep as SepMedians);
    }
  }

  await db.query(
    `insert into fomc_decisions
      (meeting_date, target_low, target_high, change_bps, vote_for, vote_against, dissents, statement_url, statement_text, statement_diff, sep, sep_deltas, released_at, captured_at, lag_ms, source_url)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb, $11::jsonb, $12::jsonb, $13, $14::timestamptz, $15, $16)
     on conflict (meeting_date) do update set
       target_low = excluded.target_low,
       target_high = excluded.target_high,
       change_bps = excluded.change_bps,
       vote_for = excluded.vote_for,
       vote_against = excluded.vote_against,
       dissents = excluded.dissents,
       statement_url = coalesce(excluded.statement_url, fomc_decisions.statement_url),
       statement_text = coalesce(excluded.statement_text, fomc_decisions.statement_text),
       statement_diff = coalesce(excluded.statement_diff, fomc_decisions.statement_diff),
       sep = coalesce(excluded.sep, fomc_decisions.sep),
       sep_deltas = coalesce(excluded.sep_deltas, fomc_decisions.sep_deltas),
       released_at = coalesce(fomc_decisions.released_at, excluded.released_at),
       captured_at = coalesce(fomc_decisions.captured_at, excluded.captured_at),
       lag_ms = coalesce(fomc_decisions.lag_ms, excluded.lag_ms),
       source_url = coalesce(excluded.source_url, fomc_decisions.source_url)`,
    [
      decision.meeting_date,
      decision.target_low,
      decision.target_high,
      decision.change_bps,
      decision.vote_for,
      decision.vote_against,
      JSON.stringify(decision.dissents ?? []),
      decision.statement_url,
      decision.statement_text ?? null,
      statementDiff == null ? null : JSON.stringify(statementDiff),
      decision.sep == null ? null : JSON.stringify(decision.sep),
      sepDeltas == null ? null : JSON.stringify(sepDeltas),
      decision.released_at,
      decision.captured_at ?? null,
      decision.lag_ms ?? null,
      decision.source_url,
    ],
  );
  return (await getFomc(db, decision.meeting_date)) ?? normalizeFomc(decision);
}

export async function getFomc(db: Db, date: string): Promise<FomcRecord | null> {
  const rows = await db.query<FomcRecord & { dissents: string[] | string; sep: unknown }>(
    "select * from fomc_decisions where meeting_date = $1",
    [date],
  );
  return rows[0] ? normalizeFomc(rows[0]) : null;
}

export async function latestFomc(db: Db): Promise<FomcRecord | null> {
  const rows = await db.query<FomcRecord & { dissents: string[] | string }>(
    "select * from fomc_decisions order by meeting_date desc limit 1",
  );
  return rows[0] ? normalizeFomc(rows[0]) : null;
}

function normalizeFomc(
  row: FomcRecord & {
    dissents: string[] | string;
    released_at?: string | Date | null;
    captured_at?: string | Date | null;
    statement_diff?: FomcStatementDiff | string | null;
    sep_deltas?: SepDeltas | string | null;
  },
): FomcRecord {
  const dissents = typeof row.dissents === "string" ? (JSON.parse(row.dissents) as string[]) : row.dissents ?? [];
  const sep = typeof row.sep === "string" ? JSON.parse(row.sep) : row.sep;
  const statement_diff =
    typeof row.statement_diff === "string" ? (JSON.parse(row.statement_diff) as FomcStatementDiff) : (row.statement_diff ?? null);
  const sep_deltas =
    typeof row.sep_deltas === "string" ? (JSON.parse(row.sep_deltas) as SepDeltas) : (row.sep_deltas ?? null);
  const normalized: FomcRecord = {
    meeting_date: row.meeting_date,
    headline: "",
    target_low: num(row.target_low),
    target_high: num(row.target_high),
    change_bps: row.change_bps == null ? null : Number(row.change_bps),
    vote_for: row.vote_for == null ? null : Number(row.vote_for),
    vote_against: row.vote_against == null ? null : Number(row.vote_against),
    dissents,
    statement_url: row.statement_url,
    statement_text: row.statement_text ?? null,
    statement_diff,
    sep,
    sep_deltas,
    released_at: row.released_at ? new Date(row.released_at).toISOString() : null,
    captured_at: row.captured_at ? new Date(row.captured_at).toISOString() : null,
    lag_ms: row.lag_ms == null ? null : Number(row.lag_ms),
    source_url: row.source_url,
  };
  normalized.headline = formatFomcHeadline(normalized);
  return normalized;
}

export interface LatencyEntry {
  release: string;
  period: string;
  source: string;
  captured_at: string;
  scheduled_at: string | null;
  lag_ms: number | null;
}

export async function recentLatencyStats(db: Db, limit = 15): Promise<LatencyEntry[]> {
  const prints = await db.query<{
    release_id: string;
    period: string;
    source: string;
    captured_at: string | Date;
    scheduled_at: string | Date | null;
    lag_ms: number | null;
  }>(
    `select release_id, period, source, captured_at, scheduled_at, lag_ms
     from release_prints
     where captured_at is not null
     order by captured_at desc
     limit $1`,
    [limit],
  );
  const fomcs = await db.query<{
    meeting_date: string;
    captured_at: string | Date;
    released_at: string | Date | null;
    lag_ms: number | null;
  }>(
    `select meeting_date, captured_at, released_at, lag_ms
     from fomc_decisions
     where captured_at is not null
     order by captured_at desc
     limit $1`,
    [limit],
  );
  const combined: LatencyEntry[] = [
    ...prints.map((row) => ({
      release: row.release_id,
      period: row.period,
      source: row.source,
      captured_at: new Date(row.captured_at).toISOString(),
      scheduled_at: row.scheduled_at ? new Date(row.scheduled_at).toISOString() : null,
      lag_ms: row.lag_ms == null ? null : Number(row.lag_ms),
    })),
    ...fomcs.map((row) => ({
      release: "fomc",
      period: row.meeting_date,
      source: "fed-direct",
      captured_at: new Date(row.captured_at).toISOString(),
      scheduled_at: row.released_at ? new Date(row.released_at).toISOString() : null,
      lag_ms: row.lag_ms == null ? null : Number(row.lag_ms),
    })),
  ];
  return combined.sort((a, b) => b.captured_at.localeCompare(a.captured_at)).slice(0, limit);
}

export interface WebhookSubscriptionRecord {
  id: string;
  url: string;
  format: "json" | "discord" | "slack" | "telegram";
  filters: {
    releases?: string[];
    event_types?: string[];
    min_surprise_abs?: number;
    speakers?: string[];
  };
  metadata: Record<string, unknown>;
  created_at: string;
}

export async function addWebhook(
  db: Db,
  id: string,
  url: string,
  options?: {
    format?: "json" | "discord" | "slack" | "telegram";
    filters?: WebhookSubscriptionRecord["filters"];
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  const format = options?.format ?? "json";
  const filters = options?.filters ?? {};
  const metadata = options?.metadata ?? {};
  await db.query(
    `insert into webhook_subscriptions (id, url, format, filters, metadata)
     values ($1, $2, $3, $4::jsonb, $5::jsonb)`,
    [id, url, format, JSON.stringify(filters), JSON.stringify(metadata)],
  );
}

export async function listWebhooks(db: Db): Promise<WebhookSubscriptionRecord[]> {
  const rows = await db.query<{
    id: string;
    url: string;
    format: "json" | "discord" | "slack" | "telegram";
    filters: WebhookSubscriptionRecord["filters"] | string;
    metadata: Record<string, unknown> | string;
    created_at: string | Date;
  }>("select id, url, format, filters, metadata, created_at from webhook_subscriptions order by created_at");
  return rows.map((row) => ({
    id: row.id,
    url: row.url,
    format: row.format ?? "json",
    filters: typeof row.filters === "string" ? (JSON.parse(row.filters) as WebhookSubscriptionRecord["filters"]) : (row.filters ?? {}),
    metadata: typeof row.metadata === "string" ? (JSON.parse(row.metadata) as Record<string, unknown>) : (row.metadata ?? {}),
    created_at: new Date(row.created_at).toISOString(),
  }));
}

export async function deleteWebhook(db: Db, id: string): Promise<boolean> {
  const rows = await db.query("delete from webhook_subscriptions where id = $1 returning id", [id]);
  return rows.length > 0;
}

export async function isEntryCaptured(db: Db, entry: StoredCalendarEntry): Promise<boolean> {
  if (entry.release === "fomc") {
    const existing = await getFomc(db, entry.date);
    if (!existing) return false;
    return entry.estimate !== "sep" || existing.sep != null;
  }
  if (entry.release === "fomc_minutes") {
    return Boolean(await getFomcMinutes(db, entry.period));
  }
  const existing = await getPrint(db, entry.release, entry.period);
  if (!existing || existing.source === "seed") return false;
  if (entry.estimate && existing.estimate !== entry.estimate) return false;
  return true;
}

// --- FOMC Minutes ---

export async function upsertFomcMinutes(db: Db, minutes: FomcMinutesRecord): Promise<FomcMinutesRecord> {
  await db.query(
    `insert into fomc_minutes
      (meeting_date, released_at, captured_at, minutes_url, summary_text, hawkish_count, dovish_count, tone, source_url)
     values ($1, $2::timestamptz, coalesce($3::timestamptz, now()), $4, $5, $6, $7, $8, $9)
     on conflict (meeting_date) do update set
       released_at = coalesce(fomc_minutes.released_at, excluded.released_at),
       captured_at = coalesce(fomc_minutes.captured_at, excluded.captured_at),
       minutes_url = coalesce(excluded.minutes_url, fomc_minutes.minutes_url),
       summary_text = coalesce(excluded.summary_text, fomc_minutes.summary_text),
       hawkish_count = excluded.hawkish_count,
       dovish_count = excluded.dovish_count,
       tone = excluded.tone,
       source_url = coalesce(excluded.source_url, fomc_minutes.source_url)`,
    [
      minutes.meeting_date,
      minutes.released_at,
      minutes.captured_at ?? null,
      minutes.minutes_url,
      minutes.summary_text,
      minutes.hawkish_count,
      minutes.dovish_count,
      minutes.tone,
      minutes.source_url,
    ],
  );
  return (await getFomcMinutes(db, minutes.meeting_date)) ?? minutes;
}

export async function getFomcMinutes(db: Db, meetingDate: string): Promise<FomcMinutesRecord | null> {
  const rows = await db.query<{
    meeting_date: string;
    released_at: string | Date | null;
    captured_at: string | Date | null;
    minutes_url: string | null;
    summary_text: string | null;
    hawkish_count: number;
    dovish_count: number;
    tone: "hawkish" | "dovish" | "neutral";
    source_url: string | null;
  }>("select * from fomc_minutes where meeting_date = $1", [meetingDate]);
  return rows[0] ? normalizeFomcMinutes(rows[0]) : null;
}

export async function latestFomcMinutes(db: Db): Promise<FomcMinutesRecord | null> {
  const rows = await db.query<{
    meeting_date: string;
    released_at: string | Date | null;
    captured_at: string | Date | null;
    minutes_url: string | null;
    summary_text: string | null;
    hawkish_count: number;
    dovish_count: number;
    tone: "hawkish" | "dovish" | "neutral";
    source_url: string | null;
  }>("select * from fomc_minutes order by meeting_date desc limit 1");
  return rows[0] ? normalizeFomcMinutes(rows[0]) : null;
}

function normalizeFomcMinutes(row: {
  meeting_date: string;
  released_at: string | Date | null;
  captured_at: string | Date | null;
  minutes_url: string | null;
  summary_text: string | null;
  hawkish_count: number;
  dovish_count: number;
  tone: "hawkish" | "dovish" | "neutral";
  source_url: string | null;
}): FomcMinutesRecord {
  const record: FomcMinutesRecord = {
    meeting_date: row.meeting_date,
    headline: "",
    released_at: row.released_at ? new Date(row.released_at).toISOString() : null,
    captured_at: row.captured_at ? new Date(row.captured_at).toISOString() : null,
    minutes_url: row.minutes_url,
    summary_text: row.summary_text,
    hawkish_count: Number(row.hawkish_count),
    dovish_count: Number(row.dovish_count),
    tone: row.tone,
    source_url: row.source_url,
  };
  record.headline = formatFomcMinutesHeadline(record);
  return record;
}

// --- Fed Speeches ---

export async function upsertFedSpeech(
  db: Db,
  speech: FedSpeechRecord,
): Promise<{ speech: FedSpeechRecord; created: boolean }> {
  const existing = await db.query<{ id: string }>("select id from fed_speeches where id = $1", [speech.id]);
  const created = existing.length === 0;
  await db.query(
    `insert into fed_speeches (id, published_at, speaker, title, location, url, captured_at)
     values ($1, $2::timestamptz, $3, $4, $5, $6, now())
     on conflict (id) do update set
       speaker = excluded.speaker,
       title = excluded.title,
       location = coalesce(excluded.location, fed_speeches.location)`,
    [speech.id, speech.published_at, speech.speaker, speech.title, speech.location, speech.url],
  );
  return { speech, created };
}

export async function listFedSpeeches(db: Db, limit = 20, since?: string): Promise<FedSpeechRecord[]> {
  const clamped = Math.min(1000, Math.max(1, limit));
  const rows = since
    ? await db.query<{
        id: string;
        published_at: string | Date;
        speaker: string;
        title: string;
        location: string | null;
        url: string;
        captured_at: string | Date;
      }>("select * from fed_speeches where published_at >= $1 order by published_at desc limit $2", [since, clamped])
    : await db.query<{
        id: string;
        published_at: string | Date;
        speaker: string;
        title: string;
        location: string | null;
        url: string;
        captured_at: string | Date;
      }>("select * from fed_speeches order by published_at desc limit $1", [clamped]);
  return rows.map((row) => ({
    id: row.id,
    published_at: new Date(row.published_at).toISOString(),
    speaker: row.speaker,
    title: row.title,
    location: row.location,
    url: row.url,
    captured_at: new Date(row.captured_at).toISOString(),
  }));
}

// --- Webhook Delivery Log ---

export interface WebhookDeliveryRecord {
  id: string;
  webhook_id: string;
  url: string;
  format: "json" | "discord" | "slack" | "telegram";
  event_type: string;
  event_key: string;
  payload: unknown;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  http_status: number | null;
  last_error: string | null;
  next_retry_at: string | null;
  created_at: string;
  delivered_at: string | null;
}

export async function createWebhookDelivery(
  db: Db,
  entry: {
    id: string;
    webhook_id: string;
    url: string;
    format?: "json" | "discord" | "slack" | "telegram";
    event_type: string;
    event_key: string;
    payload: unknown;
  },
): Promise<void> {
  await db.query(
    `insert into webhook_deliveries (id, webhook_id, url, format, event_type, event_key, payload, status, attempts)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, 'pending', 0)`,
    [entry.id, entry.webhook_id, entry.url, entry.format ?? "json", entry.event_type, entry.event_key, JSON.stringify(entry.payload)],
  );
}

export async function updateWebhookDelivery(
  db: Db,
  id: string,
  update: {
    status: "pending" | "delivered" | "failed";
    attempts: number;
    http_status?: number | null;
    last_error?: string | null;
    delivered_at?: string | null;
    next_retry_at?: string | null;
  },
): Promise<void> {
  await db.query(
    `update webhook_deliveries
     set status = $2,
         attempts = $3,
         http_status = $4,
         last_error = $5,
         delivered_at = $6::timestamptz,
         next_retry_at = $7::timestamptz
     where id = $1`,
    [
      id,
      update.status,
      update.attempts,
      update.http_status ?? null,
      update.last_error ?? null,
      update.delivered_at ?? null,
      update.next_retry_at ?? null,
    ],
  );
}

export async function getWebhookDelivery(db: Db, id: string): Promise<WebhookDeliveryRecord | null> {
  const rows = await db.query<
    WebhookDeliveryRecord & { created_at: string | Date; delivered_at: string | Date | null; next_retry_at: string | Date | null }
  >("select * from webhook_deliveries where id = $1", [id]);
  return rows[0] ? normalizeWebhookDelivery(rows[0]) : null;
}

export async function listWebhookDeliveries(
  db: Db,
  options?: { status?: string; limit?: number },
): Promise<WebhookDeliveryRecord[]> {
  const limit = Math.min(100, Math.max(1, options?.limit ?? 50));
  const status = options?.status;
  const rows = status
    ? await db.query<
        WebhookDeliveryRecord & { created_at: string | Date; delivered_at: string | Date | null; next_retry_at: string | Date | null }
      >("select * from webhook_deliveries where status = $1 order by created_at desc limit $2", [status, limit])
    : await db.query<
        WebhookDeliveryRecord & { created_at: string | Date; delivered_at: string | Date | null; next_retry_at: string | Date | null }
      >("select * from webhook_deliveries order by created_at desc limit $1", [limit]);
  return rows.map(normalizeWebhookDelivery);
}

export async function listDueWebhookDeliveries(db: Db, limit = 25): Promise<WebhookDeliveryRecord[]> {
  const rows = await db.query<
    WebhookDeliveryRecord & { created_at: string | Date; delivered_at: string | Date | null; next_retry_at: string | Date | null }
  >(
    `select * from webhook_deliveries
     where status = 'pending' and next_retry_at is not null and next_retry_at <= now()
     order by next_retry_at asc
     limit $1`,
    [limit],
  );
  return rows.map(normalizeWebhookDelivery);
}

function normalizeWebhookDelivery(
  row: WebhookDeliveryRecord & { created_at: string | Date; delivered_at: string | Date | null; next_retry_at?: string | Date | null },
): WebhookDeliveryRecord {
  return {
    id: row.id,
    webhook_id: row.webhook_id,
    url: row.url,
    format: row.format ?? "json",
    event_type: row.event_type,
    event_key: row.event_key,
    payload: typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload,
    status: row.status,
    attempts: Number(row.attempts),
    http_status: row.http_status == null ? null : Number(row.http_status),
    last_error: row.last_error ?? null,
    next_retry_at: row.next_retry_at ? new Date(row.next_retry_at).toISOString() : null,
    created_at: new Date(row.created_at).toISOString(),
    delivered_at: row.delivered_at ? new Date(row.delivered_at).toISOString() : null,
  };
}

// --- Health & Operational Telemetry ---

export interface HealthReleaseRow {
  release: string;
  latest_period: string | null;
  source: string | null;
  captured_at: string | null;
  lag_ms: number | null;
}

export interface HealthStoreMetrics {
  ping_ms: number;
  counts: {
    prints: number;
    calendar_entries: number;
    fomc_decisions: number;
    fomc_minutes: number;
    fed_speeches: number;
    webhooks: number;
  };
  webhooks: {
    subscriptions: number;
    delivered_24h: number;
    failed_24h: number;
    pending: number;
  };
  releases: HealthReleaseRow[];
}

export async function getHealthMetrics(db: Db): Promise<HealthStoreMetrics> {
  const pingStart = performance.now();
  await db.query("select 1 as ok");
  const ping_ms = Math.max(0, Math.round((performance.now() - pingStart) * 10) / 10);

  const [countRows, webhookRows, latestPrintRows, latestFomcRows, latestMinutesRows] = await Promise.all([
    db.query<{
      prints: string;
      calendar_entries: string;
      fomc_decisions: string;
      fomc_minutes: string;
      fed_speeches: string;
      webhooks: string;
    }>(`select
        (select count(*) from release_prints)::text as prints,
        (select count(*) from calendar_entries)::text as calendar_entries,
        (select count(*) from fomc_decisions)::text as fomc_decisions,
        (select count(*) from fomc_minutes)::text as fomc_minutes,
        (select count(*) from fed_speeches)::text as fed_speeches,
        (select count(*) from webhook_subscriptions)::text as webhooks`),
    db.query<{ status: string; count: string }>(
      `select status, count(*)::text as count
       from webhook_deliveries
       where status = 'pending' or created_at >= now() - interval '24 hours'
       group by status`,
    ),
    db.query<{
      release_id: string;
      period: string;
      source: string;
      captured_at: string | Date | null;
      lag_ms: number | null;
    }>(
      `select distinct on (release_id) release_id, period, source, captured_at, lag_ms
       from release_prints
       order by release_id, period desc`,
    ),
    db.query<{
      meeting_date: string;
      captured_at: string | Date | null;
      lag_ms: number | null;
    }>(
      `select meeting_date, captured_at, lag_ms
       from fomc_decisions
       order by meeting_date desc
       limit 1`,
    ),
    db.query<{
      meeting_date: string;
      captured_at: string | Date | null;
    }>(
      `select meeting_date, captured_at
       from fomc_minutes
       order by meeting_date desc
       limit 1`,
    ),
  ]);

  const c = countRows[0];
  const counts = {
    prints: Number(c?.prints ?? 0),
    calendar_entries: Number(c?.calendar_entries ?? 0),
    fomc_decisions: Number(c?.fomc_decisions ?? 0),
    fomc_minutes: Number(c?.fomc_minutes ?? 0),
    fed_speeches: Number(c?.fed_speeches ?? 0),
    webhooks: Number(c?.webhooks ?? 0),
  };

  let delivered_24h = 0;
  let failed_24h = 0;
  let pending = 0;
  for (const row of webhookRows) {
    const n = Number(row.count ?? 0);
    if (row.status === "delivered") delivered_24h = n;
    else if (row.status === "failed") failed_24h = n;
    else if (row.status === "pending") pending = n;
  }

  const byRelease = new Map<string, HealthReleaseRow>();
  for (const row of latestPrintRows) {
    byRelease.set(row.release_id, {
      release: row.release_id,
      latest_period: row.period,
      source: row.source,
      captured_at: row.captured_at ? new Date(row.captured_at).toISOString() : null,
      lag_ms: row.lag_ms == null ? null : Number(row.lag_ms),
    });
  }
  if (latestFomcRows[0]) {
    byRelease.set("fomc", {
      release: "fomc",
      latest_period: latestFomcRows[0].meeting_date,
      source: "fed-direct",
      captured_at: latestFomcRows[0].captured_at ? new Date(latestFomcRows[0].captured_at).toISOString() : null,
      lag_ms: latestFomcRows[0].lag_ms == null ? null : Number(latestFomcRows[0].lag_ms),
    });
  }
  if (latestMinutesRows[0]) {
    byRelease.set("fomc_minutes", {
      release: "fomc_minutes",
      latest_period: latestMinutesRows[0].meeting_date,
      source: "fed-direct",
      captured_at: latestMinutesRows[0].captured_at ? new Date(latestMinutesRows[0].captured_at).toISOString() : null,
      lag_ms: null,
    });
  }

  const releases: HealthReleaseRow[] = Object.keys(RELEASES).map(
    (id) =>
      byRelease.get(id) ?? {
        release: id,
        latest_period: null,
        source: null,
        captured_at: null,
        lag_ms: null,
      },
  );

  return {
    ping_ms,
    counts,
    webhooks: {
      subscriptions: counts.webhooks,
      delivered_24h,
      failed_24h,
      pending,
    },
    releases,
  };
}

// --- Phase 3: Durable SSE Event Log (Last-Event-ID Replay) ---

export async function recordFeedEvent(db: Db, event: FeedEvent): Promise<FeedEvent> {
  const eventId =
    event.id ??
    `${event.type}:${event.release ?? event.meeting_date ?? event.speech_id ?? event.cusip ?? "evt"}:${Date.now()}:${randomUUID().slice(0, 8)}`;
  const rows = await db.query<{ seq: string }>(
    `insert into feed_events (event_id, event_type, release_id, payload)
     values ($1, $2, $3, $4::jsonb)
     on conflict (event_id) do update set payload = excluded.payload
     returning seq::text as seq`,
    [eventId, event.type, event.release ?? null, JSON.stringify({ ...event, id: eventId })],
  );
  const seq = Number(rows[0]?.seq ?? 0);
  return { ...event, id: String(seq || eventId), seq };
}

export async function listFeedEventsSince(db: Db, sinceSeq: number, limit = 100): Promise<FeedEvent[]> {
  const clamped = Math.min(200, Math.max(1, limit));
  const rows = await db.query<{ seq: string; payload: FeedEvent | string }>(
    `select seq::text as seq, payload
     from feed_events
     where seq > $1
     order by seq asc
     limit $2`,
    [sinceSeq, clamped],
  );
  return rows.map((row) => {
    const parsed = typeof row.payload === "string" ? (JSON.parse(row.payload) as FeedEvent) : row.payload;
    return { ...parsed, id: String(row.seq), seq: Number(row.seq) };
  });
}

// --- Phase 3: Batch Consensus Lookup (for /calendar.ics, /briefing/*, and ops alerts) ---

export async function listConsensusForEntries(
  db: Db,
  entries: Array<{ release: string; period: string }>,
): Promise<Map<string, Record<string, { value: number; source: string }>>> {
  const result = new Map<string, Record<string, { value: number; source: string }>>();
  if (!entries.length) return result;

  const keys = new Set(entries.map((e) => `${e.release}:${e.period}`));
  const releases = [...new Set(entries.map((e) => e.release))];

  const [cached, overrides] = await Promise.all([
    db.query<{ release_id: string; period: string; metric: string; value: number; source: string }>(
      "select release_id, period, metric, value, source from consensus_cache where release_id = any($1::text[])",
      [releases],
    ),
    db.query<{ release_id: string; period: string; metric: string; value: number }>(
      "select release_id, period, metric, value from consensus_overrides where release_id = any($1::text[])",
      [releases],
    ),
  ]);

  for (const row of cached) {
    const key = `${row.release_id}:${row.period}`;
    if (!keys.has(key)) continue;
    const bag = result.get(key) ?? {};
    bag[row.metric] = { value: Number(row.value), source: row.source };
    result.set(key, bag);
  }
  for (const row of overrides) {
    const key = `${row.release_id}:${row.period}`;
    if (!keys.has(key)) continue;
    const bag = result.get(key) ?? {};
    bag[row.metric] = { value: Number(row.value), source: "override" };
    result.set(key, bag);
  }
  return result;
}

// --- Phase 3: US Treasury Auctions ---

export async function upsertTreasuryAuctions(
  db: Db,
  auctions: TreasuryAuctionRecord[],
): Promise<{ total: number; created: TreasuryAuctionRecord[] }> {
  const created: TreasuryAuctionRecord[] = [];
  for (const a of auctions) {
    const existing = await db.query<{ cusip: string }>(
      "select cusip from treasury_auctions where cusip = $1 and issue_date = $2",
      [a.cusip, a.issue_date],
    );
    await db.query(
      `insert into treasury_auctions
        (cusip, issue_date, record_date, security_type, security_term, high_yield, bid_to_cover, indirect_pct, direct_pct, primary_dealer_pct, offering_amount, accepted_amount, source_url, captured_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now())
       on conflict (cusip, issue_date) do update set
         high_yield = coalesce(excluded.high_yield, treasury_auctions.high_yield),
         bid_to_cover = coalesce(excluded.bid_to_cover, treasury_auctions.bid_to_cover),
         indirect_pct = coalesce(excluded.indirect_pct, treasury_auctions.indirect_pct),
         direct_pct = coalesce(excluded.direct_pct, treasury_auctions.direct_pct),
         primary_dealer_pct = coalesce(excluded.primary_dealer_pct, treasury_auctions.primary_dealer_pct),
         offering_amount = coalesce(excluded.offering_amount, treasury_auctions.offering_amount),
         accepted_amount = coalesce(excluded.accepted_amount, treasury_auctions.accepted_amount),
         source_url = coalesce(excluded.source_url, treasury_auctions.source_url)`,
      [
        a.cusip,
        a.issue_date,
        a.record_date,
        a.security_type,
        a.security_term,
        a.high_yield,
        a.bid_to_cover,
        a.indirect_pct,
        a.direct_pct,
        a.primary_dealer_pct,
        a.offering_amount,
        a.accepted_amount,
        a.source_url,
      ],
    );
    if (existing.length === 0) {
      created.push({ ...a, headline: a.headline ?? formatAuctionHeadline(a) });
    }
  }
  return { total: auctions.length, created };
}

export async function listTreasuryAuctions(
  db: Db,
  options?: { term?: string; limit?: number; since?: string },
): Promise<TreasuryAuctionRecord[]> {
  const limit = Math.min(5000, Math.max(1, options?.limit ?? 20));
  const term = options?.term?.trim();
  const since = options?.since?.trim();
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (term) {
    params.push(term);
    clauses.push(`lower(security_term) = lower($${params.length})`);
  }
  if (since) {
    params.push(since);
    clauses.push(`issue_date >= $${params.length}`);
  }
  params.push(limit);
  const where = clauses.length ? `where ${clauses.join(" and ")} ` : "";
  const rows = await db.query<TreasuryAuctionRecord & { captured_at: string | Date }>(
    `select * from treasury_auctions ${where}order by issue_date desc limit $${params.length}`,
    params,
  );
  return rows.map((row) => {
    const rec: TreasuryAuctionRecord = {
      cusip: row.cusip,
      issue_date: row.issue_date,
      record_date: row.record_date ?? null,
      security_type: row.security_type,
      security_term: row.security_term,
      high_yield: num(row.high_yield),
      bid_to_cover: num(row.bid_to_cover),
      indirect_pct: num(row.indirect_pct),
      direct_pct: num(row.direct_pct),
      primary_dealer_pct: num(row.primary_dealer_pct),
      offering_amount: num(row.offering_amount),
      accepted_amount: num(row.accepted_amount),
      captured_at: new Date(row.captured_at).toISOString(),
      source_url: row.source_url ?? null,
    };
    rec.headline = formatAuctionHeadline(rec);
    return rec;
  });
}

// --- Phase 3: Daily Market Rates (Treasury Yields & Breakevens) ---

export async function upsertMarketRates(db: Db, rates: MarketRateRecord[]): Promise<number> {
  for (const r of rates) {
    await db.query(
      `insert into market_rates (obs_date, series, value, source, captured_at)
       values ($1, $2, $3, $4, now())
       on conflict (obs_date, series) do update set
         value = excluded.value,
         source = excluded.source,
         captured_at = now()`,
      [r.obs_date, r.series, r.value, r.source],
    );
  }
  return rates.length;
}

export async function latestMarketRates(db: Db): Promise<MarketRateRecord[]> {
  const rows = await db.query<MarketRateRecord & { captured_at: string | Date }>(
    `select distinct on (series) obs_date, series, value, source, captured_at
     from market_rates
     order by series, obs_date desc`,
  );
  return rows.map((row) => ({
    obs_date: row.obs_date,
    series: row.series,
    value: Number(row.value),
    source: row.source,
    captured_at: new Date(row.captured_at).toISOString(),
  }));
}

export async function listMarketRates(db: Db, series: string, limit = 30, since?: string): Promise<MarketRateRecord[]> {
  const clamped = Math.min(10000, Math.max(1, limit));
  const rows = since
    ? await db.query<MarketRateRecord & { captured_at: string | Date }>(
        "select obs_date, series, value, source, captured_at from market_rates where series = $1 and obs_date >= $2 order by obs_date desc limit $3",
        [series, since, clamped],
      )
    : await db.query<MarketRateRecord & { captured_at: string | Date }>(
        "select obs_date, series, value, source, captured_at from market_rates where series = $1 order by obs_date desc limit $2",
        [series, clamped],
      );
  return rows.map((row) => ({
    obs_date: row.obs_date,
    series: row.series,
    value: Number(row.value),
    source: row.source,
    captured_at: new Date(row.captured_at).toISOString(),
  }));
}

// --- Phase 3: Ops Alerts (Dead-Man's Switch) ---

export interface OpsAlertRecord {
  id: string;
  alert_key: string;
  severity: "critical" | "warning" | "info";
  area: string;
  message: string;
  fired_at: string;
  resolved_at: string | null;
}

export async function upsertOpsAlert(
  db: Db,
  alert: { id: string; alert_key: string; severity: "critical" | "warning" | "info"; area: string; message: string },
): Promise<{ record: OpsAlertRecord; newlyFired: boolean }> {
  const existing = await db.query<OpsAlertRecord & { fired_at: string | Date; resolved_at: string | Date | null }>(
    "select * from ops_alerts where alert_key = $1",
    [alert.alert_key],
  );
  const wasActive = Boolean(existing[0] && !existing[0].resolved_at);
  await db.query(
    `insert into ops_alerts (id, alert_key, severity, area, message, fired_at, resolved_at)
     values ($1, $2, $3, $4, $5, now(), null)
     on conflict (alert_key) do update set
       severity = excluded.severity,
       message = excluded.message,
       fired_at = case when ops_alerts.resolved_at is not null then now() else ops_alerts.fired_at end,
       resolved_at = null`,
    [alert.id, alert.alert_key, alert.severity, alert.area, alert.message],
  );
  const rows = await db.query<OpsAlertRecord & { fired_at: string | Date; resolved_at: string | Date | null }>(
    "select * from ops_alerts where alert_key = $1",
    [alert.alert_key],
  );
  const row = rows[0];
  return {
    newlyFired: !wasActive,
    record: {
      id: row.id,
      alert_key: row.alert_key,
      severity: row.severity,
      area: row.area,
      message: row.message,
      fired_at: new Date(row.fired_at).toISOString(),
      resolved_at: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
    },
  };
}

export async function resolveOpsAlert(db: Db, alertKey: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    "update ops_alerts set resolved_at = now() where alert_key = $1 and resolved_at is null returning id",
    [alertKey],
  );
  return rows.length > 0;
}

export async function listOpsAlerts(db: Db, options?: { activeOnly?: boolean; limit?: number }): Promise<OpsAlertRecord[]> {
  const limit = Math.min(100, Math.max(1, options?.limit ?? 50));
  const rows = options?.activeOnly
    ? await db.query<OpsAlertRecord & { fired_at: string | Date; resolved_at: string | Date | null }>(
        "select * from ops_alerts where resolved_at is null order by fired_at desc limit $1",
        [limit],
      )
    : await db.query<OpsAlertRecord & { fired_at: string | Date; resolved_at: string | Date | null }>(
        "select * from ops_alerts order by fired_at desc limit $1",
        [limit],
      );
  return rows.map((row) => ({
    id: row.id,
    alert_key: row.alert_key,
    severity: row.severity,
    area: row.area,
    message: row.message,
    fired_at: new Date(row.fired_at).toISOString(),
    resolved_at: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
  }));
}

// --- FRED Macro Boards (Housing, H.4.1 Liquidity, VIXCLS) ---

export interface FredSnapshotRecord<T = unknown> {
  board: string;
  data_ts: number;
  as_of: string;
  sig: string;
  payload: T;
  updated_at: string;
}

export interface FredSnapshotMeta {
  board: string;
  data_ts: number;
  as_of: string;
  sig: string;
  updated_at: string;
}

export async function upsertFredSnapshot<T>(
  db: Db,
  board: string,
  payload: T,
  sig: string,
  nowMs = Date.now(),
): Promise<{ snapshot: FredSnapshotRecord<T>; created: boolean; changed: boolean }> {
  const existing = await db.query<{ sig: string; data_ts: string | number; as_of: string | Date }>(
    "select sig, data_ts, as_of from fred_snapshots where board = $1",
    [board],
  );
  const prev = existing[0];
  const created = !prev;
  const changed = !prev || prev.sig !== sig;
  const dataTs = changed ? nowMs : Number(prev.data_ts);
  const asOfIso = changed ? new Date(nowMs).toISOString() : new Date(prev.as_of).toISOString();
  const updatedIso = new Date(nowMs).toISOString();

  await db.query(
    `insert into fred_snapshots (board, data_ts, as_of, sig, payload, updated_at)
     values ($1, $2, $3::timestamptz, $4, $5::jsonb, $6::timestamptz)
     on conflict (board) do update set
       data_ts = excluded.data_ts,
       as_of = excluded.as_of,
       sig = excluded.sig,
       payload = excluded.payload,
       updated_at = excluded.updated_at`,
    [board, dataTs, asOfIso, sig, JSON.stringify(payload), updatedIso],
  );

  return {
    created,
    changed,
    snapshot: {
      board,
      data_ts: dataTs,
      as_of: asOfIso,
      sig,
      payload,
      updated_at: updatedIso,
    },
  };
}

export async function getFredSnapshot<T = unknown>(db: Db, board: string): Promise<FredSnapshotRecord<T> | null> {
  const rows = await db.query<{
    board: string;
    data_ts: string | number;
    as_of: string | Date;
    sig: string;
    payload: T | string;
    updated_at: string | Date;
  }>("select board, data_ts, as_of, sig, payload, updated_at from fred_snapshots where board = $1", [board]);
  const row = rows[0];
  if (!row) return null;
  return {
    board: row.board,
    data_ts: Number(row.data_ts),
    as_of: new Date(row.as_of).toISOString(),
    sig: row.sig,
    payload: (typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload) as T,
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

export async function listFredSnapshotMeta(db: Db): Promise<FredSnapshotMeta[]> {
  const rows = await db.query<{
    board: string;
    data_ts: string | number;
    as_of: string | Date;
    sig: string;
    updated_at: string | Date;
  }>("select board, data_ts, as_of, sig, updated_at from fred_snapshots order by board");
  return rows.map((row) => ({
    board: row.board,
    data_ts: Number(row.data_ts),
    as_of: new Date(row.as_of).toISOString(),
    sig: row.sig,
    updated_at: new Date(row.updated_at).toISOString(),
  }));
}




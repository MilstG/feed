import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { appRoot, type Db } from "./db.js";
import {
  RELEASES,
  calendarId,
  comparePeriods,
  isPrintRelease,
  previousPeriod,
  ruleCalendar,
  type ReleaseDef,
} from "./domain.js";
import { deriveBlsRelease, type Actuals, type CalendarEntry } from "./parsers.js";

export interface MetricValue {
  actual: number | null;
  consensus: number | null;
  prior: number | null;
  revised_prior: number | null;
  unit: string;
}

export interface PrintRecord {
  release: string;
  name: string;
  agency: string;
  period: string;
  released_at: string | null;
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
  agency: string;
  estimate: string | null;
  source_url: string | null;
}

export interface FomcRecord {
  meeting_date: string;
  target_low: number | null;
  target_high: number | null;
  change_bps: number | null;
  vote_for: number | null;
  vote_against: number | null;
  dissents: string[];
  statement_url: string | null;
  sep: unknown;
  released_at: string | null;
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
  return rows.map((row) => ({
    release: row.release_id,
    name: RELEASES[row.release_id]?.name ?? row.release_id,
    period: row.period,
    date: row.release_date,
    time: row.release_time.slice(0, 5),
    timezone: "America/New_York",
    agency: row.agency,
    estimate: row.estimate,
    source_url: row.source_url,
  }));
}

export interface HistoryRow extends Actuals {
  source?: string;
  sourceUrl?: string | null;
  releasedAt?: string | null;
}

export async function replaceHistory(db: Db, release: string, rows: HistoryRow[], source = "official"): Promise<void> {
  const ordered = [...rows].sort((a, b) => comparePeriods(a.period, b.period));
  const definition = RELEASES[release];
  if (!definition) return;
  await db.tx(async (query) => {
    for (const row of ordered) {
      const priorPeriod = previousPeriod(row.period);
      const priorRow = priorPeriod ? ordered.find((candidate) => candidate.period === priorPeriod) : undefined;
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
       released_at = coalesce(excluded.released_at, release_prints.released_at),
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

export async function publishLatest(
  db: Db,
  release: string,
  rows: HistoryRow[],
  source: string,
): Promise<PublishResult> {
  const ordered = [...rows].sort((a, b) => comparePeriods(a.period, b.period));
  const latest = ordered.at(-1);
  const definition = RELEASES[release];
  if (!latest || !definition) return { created: false, revised: false, changed: false, print: null };
  const previous = ordered.at(-2);
  return db.tx(async (query) => {
    const storedLatest = await query<{ period: string }>(
      "select period from release_prints where release_id = $1 order by period desc limit 1",
      [release],
    );
    const already = storedLatest[0]?.period === latest.period;
    const storedPrevious = previous ? await metricMap(query, release, previous.period) : {};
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
    let changed = !already;
    if (already) {
      for (const [metric, value] of Object.entries(latest.values)) {
        if (existingLatest[metric] !== value) changed = true;
      }
    }
    await query(
      `insert into release_prints (release_id, period, released_at, source, source_url, estimate, detail)
       values ($1, $2, coalesce($3::timestamptz, now()), $4, $5, $6, $7::jsonb)
       on conflict (release_id, period) do update set
         released_at = coalesce(release_prints.released_at, excluded.released_at),
         source = excluded.source,
         source_url = coalesce(excluded.source_url, release_prints.source_url),
         estimate = coalesce(excluded.estimate, release_prints.estimate),
         detail = release_prints.detail || excluded.detail`,
      [
        release,
        latest.period,
        latest.releasedAt ?? null,
        source,
        latest.sourceUrl ?? null,
        latest.estimate ?? null,
        JSON.stringify(latest.detail ?? {}),
      ],
    );
    for (const [metric, actual] of Object.entries(latest.values)) {
      const unit = definition.metrics[metric]?.unit ?? "number";
      const prior = already ? null : (storedPrevious[metric] ?? previous?.values[metric] ?? null);
      const revisedPrior =
        !already && previous && storedPrevious[metric] != null && storedPrevious[metric] !== previous.values[metric]
          ? previous.values[metric]
          : null;
      await query(
        `insert into print_metrics (release_id, period, metric, actual, consensus, prior, revised_prior, unit)
         values ($1, $2, $3, $4, null, $5, $6, $7)
         on conflict (release_id, period, metric) do update set
           actual = excluded.actual,
           prior = coalesce(print_metrics.prior, excluded.prior),
           revised_prior = coalesce(excluded.revised_prior, print_metrics.revised_prior)`,
        [release, latest.period, metric, actual, prior, revisedPrior, unit],
      );
    }
    const print = await readPrint(query, release, latest.period);
    return { created: !already, revised, changed, print };
  });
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
): Promise<void> {
  for (const point of points) {
    const override = await db.query(
      "select 1 from consensus_overrides where release_id = $1 and period = $2 and metric = $3",
      [point.release, point.period, point.metric],
    );
    if (override.length) continue;
    await db.query(
      `update print_metrics set consensus = $4
       where release_id = $1 and period = $2 and metric = $3 and consensus is null`,
      [point.release, point.period, point.metric, point.consensus],
    );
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

export async function listPrints(db: Db, release: string, limit: number): Promise<PrintRecord[]> {
  const periods = await db.query<{ period: string }>(
    "select period from release_prints where release_id = $1 order by period desc limit $2",
    [release, limit],
  );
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
    source: string;
    source_url: string | null;
    estimate: string | null;
    detail: Record<string, unknown> | string;
  }>("select released_at, source, source_url, estimate, detail from release_prints where release_id = $1 and period = $2", [
    release,
    period,
  ]);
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
  return {
    release,
    name: definition?.name ?? release,
    agency: definition?.agency ?? "",
    period,
    released_at: header.released_at ? new Date(header.released_at).toISOString() : null,
    source: header.source,
    source_url: header.source_url,
    estimate: header.estimate,
    detail,
    metrics: Object.fromEntries(
      metrics.map((metric) => [
        metric.metric,
        {
          actual: num(metric.actual),
          consensus: num(metric.consensus),
          prior: num(metric.prior),
          revised_prior: num(metric.revised_prior),
          unit: metric.unit,
        },
      ]),
    ),
  };
}

function num(value: number | null): number | null {
  return value == null ? null : Number(value);
}

export async function upsertFomc(db: Db, decision: FomcRecord): Promise<void> {
  await db.query(
    `insert into fomc_decisions
      (meeting_date, target_low, target_high, change_bps, vote_for, vote_against, dissents, statement_url, sep, released_at, source_url)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11)
     on conflict (meeting_date) do update set
       target_low = excluded.target_low,
       target_high = excluded.target_high,
       change_bps = excluded.change_bps,
       vote_for = excluded.vote_for,
       vote_against = excluded.vote_against,
       dissents = excluded.dissents,
       statement_url = coalesce(excluded.statement_url, fomc_decisions.statement_url),
       sep = coalesce(excluded.sep, fomc_decisions.sep),
       released_at = coalesce(fomc_decisions.released_at, excluded.released_at),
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
      decision.sep == null ? null : JSON.stringify(decision.sep),
      decision.released_at,
      decision.source_url,
    ],
  );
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

function normalizeFomc(row: FomcRecord & { dissents: string[] | string; released_at?: string | Date | null }): FomcRecord {
  const dissents = typeof row.dissents === "string" ? (JSON.parse(row.dissents) as string[]) : row.dissents ?? [];
  return {
    ...row,
    target_low: num(row.target_low),
    target_high: num(row.target_high),
    change_bps: row.change_bps == null ? null : Number(row.change_bps),
    vote_for: row.vote_for == null ? null : Number(row.vote_for),
    vote_against: row.vote_against == null ? null : Number(row.vote_against),
    dissents,
    released_at: row.released_at ? new Date(row.released_at).toISOString() : null,
    sep: typeof row.sep === "string" ? JSON.parse(row.sep) : row.sep,
  };
}

export async function addWebhook(db: Db, id: string, url: string): Promise<void> {
  await db.query("insert into webhook_subscriptions (id, url) values ($1, $2)", [id, url]);
}

export async function listWebhooks(db: Db): Promise<Array<{ id: string; url: string; created_at: string }>> {
  const rows = await db.query<{ id: string; url: string; created_at: string | Date }>(
    "select id, url, created_at from webhook_subscriptions order by created_at",
  );
  return rows.map((row) => ({ ...row, created_at: new Date(row.created_at).toISOString() }));
}

export async function deleteWebhook(db: Db, id: string): Promise<boolean> {
  const rows = await db.query("delete from webhook_subscriptions where id = $1 returning id", [id]);
  return rows.length > 0;
}

export async function dueCalendar(db: Db, fromDate: string, toDate: string): Promise<StoredCalendarEntry[]> {
  return listCalendar(db, fromDate, toDate);
}

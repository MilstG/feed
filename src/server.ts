import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { buildBriefing } from "./briefing.js";
import { getConfig, type AppConfig } from "./config.js";
import { createTradingEconomicsProvider } from "./consensus.js";
import { DASHBOARD_HTML } from "./dashboard.js";
import { isIsoDate, isPeriod, isPrintRelease, nyNow, weekBounds, PRINT_RELEASES, RELEASES } from "./domain.js";
import type { Db } from "./db.js";
import { feedEvents, type FeedEvent } from "./events.js";
import {
  formatWebhookPayload,
  isValidWebhookFormat,
  matchesWebhookFilter,
  sanitizeWebhookFilter,
  type WebhookFilter,
  type WebhookFormat,
} from "./formatters.js";
import type { HousingBoardPayload, LiquidityBoardPayload, VixBoardPayload } from "./fred-boards.js";
import { HEALTH_DASHBOARD_HTML } from "./health-ui.js";
import { renderCalendarIcs } from "./ical.js";
import {
  ingestErrors,
  ingestRelease,
  listIngestErrorDetails,
  pollFedSpeeches,
  pollFomcMeeting,
  pollFomcMinutesMeeting,
  pollHousingBoard,
  pollLiquidityBoard,
  pollMarketRates,
  pollTreasuryAuctions,
  pollVixBoard,
} from "./ingest.js";
import { getMacroMonitorSnapshot, pollMacroMonitor } from "./macro-monitor.js";
import { schedulerStatus } from "./scheduler.js";
import {
  addWebhook,
  createWebhookDelivery,
  deleteWebhook,
  getFomc,
  getFomcMinutes,
  getFredSnapshot,
  getHealthMetrics,
  getPrint,
  getWebhookDelivery,
  latestFomc,
  latestFomcMinutes,
  latestMarketRates,
  latestPrints,
  listCalendar,
  listConsensusForEntries,
  listDueWebhookDeliveries,
  listFedSpeeches,
  listFeedEventsSince,
  listFredSnapshotMeta,
  listMarketRates,
  listOpsAlerts,
  listPrints,
  listTreasuryAuctions,
  listWebhookDeliveries,
  listWebhooks,
  recentLatencyStats,
  setConsensus,
  updateWebhookDelivery,
  upsertCalendar,
} from "./store.js";
import { RATE_SERIES_META } from "./treasury.js";

const hits = new Map<string, number[]>();
const serverStartedAt = new Date().toISOString();

export interface HealthIssue {
  severity: "critical" | "warning" | "info";
  area: string;
  message: string;
  action?: string;
}

export function buildServer(db: Db): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 16_384 });
  let sseClients = 0;

  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (path === "/health" || path === "/health/ui" || path === "/status" || path === "/dashboard") return;
    const config = getConfig();
    if (!config.apiKey && !config.adminApiKey) {
      return reply.code(503).send({
        error: "api_locked",
        message: "MACRO_API_KEY is not set. Every data route stays locked until that variable exists.",
      });
    }
    const header = request.headers["x-api-key"];
    const provided = Array.isArray(header) ? header[0] : header ?? "";
    const matchesAdmin = Boolean(config.adminApiKey && keysMatch(provided, config.adminApiKey));
    const matchesRead = Boolean(config.apiKey && keysMatch(provided, config.apiKey));
    if (!matchesAdmin && !matchesRead) return reply.code(401).send({ error: "unauthorized" });

    // If MACRO_ADMIN_API_KEY is configured, restrict admin & webhook mutations to the admin key
    if (config.adminApiKey && !matchesAdmin && isAdminRoute(request.method, path)) {
      return reply.code(403).send({
        error: "admin_required",
        message: "This route requires MACRO_ADMIN_API_KEY.",
      });
    }

    if (!allow(provided, config.rateLimitPerMin)) return reply.code(429).send({ error: "rate_limited" });
  });

  app.get("/dashboard", async (_request, reply) => {
    return reply.type("text/html; charset=utf-8").send(DASHBOARD_HTML);
  });

  app.get("/status", async (_request, reply) => {
    return reply.type("text/html; charset=utf-8").send(HEALTH_DASHBOARD_HTML);
  });

  app.get("/health/ui", async (_request, reply) => {
    return reply.redirect("/status");
  });

  app.get("/health", async () => {
    const config = getConfig();
    const checkedAt = new Date().toISOString();
    const sources = {
      bls: config.blsApiKey ? ("configured" as const) : ("degraded" as const),
      bea: flag(config.beaApiKey),
      census: flag(config.censusApiKey),
      dol: "live" as const,
      fred: flag(config.fredApiKey),
      fed: "live" as const,
      fed_speeches: "live" as const,
      ism: "live" as const,
      nowcast: "live" as const,
      trading_economics: config.tradingEconomicsApiKey ? ("configured" as const) : ("off" as const),
    };

    const sched = schedulerStatus();
    const errorDetails = listIngestErrorDetails();
    const latency = await recentLatencyStats(db, 10).catch(() => []);

    let dbHealth: {
      ok: boolean;
      engine: "postgres" | "pglite";
      ping_ms: number | null;
      error?: string;
      counts?: {
        prints: number;
        calendar_entries: number;
        fomc_decisions: number;
        fomc_minutes: number;
        fed_speeches: number;
        webhooks: number;
      };
    };
    let webhooksSummary = {
      configured: Boolean(config.webhookSecret),
      subscriptions: 0,
      delivered_24h: 0,
      failed_24h: 0,
      pending: 0,
    };
    let releaseRows: Array<{
      release: string;
      name: string;
      agency: string;
      latest_period: string | null;
      source: string | null;
      captured_at: string | null;
      lag_ms: number | null;
      error: string | null;
      is_sniper_active: boolean;
    }> = [];

    const activeSniperReleases = new Set(sched.active_snipers.map((key) => key.split(":")[0]));

    try {
      const metrics = await getHealthMetrics(db);
      dbHealth = {
        ok: true,
        engine: config.databaseUrl ? "postgres" : "pglite",
        ping_ms: metrics.ping_ms,
        counts: metrics.counts,
      };
      webhooksSummary = {
        configured: Boolean(config.webhookSecret),
        ...metrics.webhooks,
      };
      releaseRows = metrics.releases.map((row) => ({
        ...row,
        name: RELEASES[row.release]?.name ?? row.release,
        agency: RELEASES[row.release]?.agency ?? "",
        error: ingestErrors.get(row.release) ?? null,
        is_sniper_active: activeSniperReleases.has(row.release),
      }));
    } catch (error) {
      dbHealth = {
        ok: false,
        engine: config.databaseUrl ? "postgres" : "pglite",
        ping_ms: null,
        error: error instanceof Error ? error.message : String(error),
      };
      releaseRows = Object.entries(RELEASES).map(([id, def]) => ({
        release: id,
        name: def.name,
        agency: def.agency,
        latest_period: null,
        source: null,
        captured_at: null,
        lag_ms: null,
        error: ingestErrors.get(id) ?? null,
        is_sniper_active: activeSniperReleases.has(id),
      }));
    }

    const issues: HealthIssue[] = [];
    if (!dbHealth.ok) {
      issues.push({
        severity: "critical",
        area: "database",
        message: `Database ping failed: ${dbHealth.error ?? "unknown error"}`,
        action: "Verify DATABASE_URL and Postgres service availability.",
      });
    }
    if (config.apiKey === "" && config.adminApiKey === "") {
      issues.push({
        severity: "warning",
        area: "auth",
        message: "MACRO_API_KEY is not set; all data endpoints return 503.",
        action: "Set MACRO_API_KEY in environment variables to unlock the API.",
      });
    }
    for (const err of errorDetails) {
      issues.push({
        severity: "warning",
        area: err.key,
        message: err.message,
        action: `Check upstream connectivity or trigger a manual poll for ${err.key}.`,
      });
    }
    if (webhooksSummary.failed_24h > 0) {
      issues.push({
        severity: "warning",
        area: "webhooks",
        message: `${webhooksSummary.failed_24h} failed webhook deliver${webhooksSummary.failed_24h === 1 ? "y" : "ies"} in the last 24h.`,
        action: "Inspect the Webhook Delivery Log below and replay failed deliveries.",
      });
    }
    if (sched.running && sched.last_tick_at) {
      const tickAgeMs = Date.now() - Date.parse(sched.last_tick_at);
      if (Number.isFinite(tickAgeMs) && tickAgeMs > 120_000) {
        issues.push({
          severity: "warning",
          area: "scheduler",
          message: `Scheduler last ticked ${Math.round(tickAgeMs / 1000)}s ago.`,
          action: "Check server logs for stalled jobs or unhandled errors.",
        });
      }
    }
    const missingKeys = [
      !config.blsApiKey ? "BLS_API_KEY" : null,
      !config.beaApiKey ? "BEA_API_KEY" : null,
      !config.censusApiKey ? "CENSUS_API_KEY" : null,
      !config.fredApiKey ? "FRED_API_KEY" : null,
    ].filter(Boolean) as string[];
    if (missingKeys.length > 0) {
      issues.push({
        severity: "info",
        area: "sources",
        message: `Optional/agency API keys not configured: ${missingKeys.join(", ")}.`,
        action: "Add missing keys to enable primary agency feeds and higher rate limits.",
      });
    }

    const activeOpsAlerts = await listOpsAlerts(db, { activeOnly: true, limit: 20 }).catch(() => []);
    for (const alert of activeOpsAlerts) {
      issues.push({
        severity: alert.alert_key.startsWith("macro_service:") ? "warning" : alert.severity,
        area: alert.area,
        message: alert.message,
      });
    }

    const fredMetaRows = await listFredSnapshotMeta(db).catch(() => []);
    const fredMetaByBoard = new Map(fredMetaRows.map((row) => [row.board, row]));
    const fredBoards = Object.fromEntries(
      (["housing", "liquidity", "vix"] as const).map((board) => {
        const meta = fredMetaByBoard.get(board);
        return [
          board,
          {
            available: Boolean(meta),
            data_ts: meta?.data_ts ?? null,
            as_of: meta?.as_of ?? null,
            updated_at: meta?.updated_at ?? null,
            error: ingestErrors.get(board) ?? null,
          },
        ];
      }),
    );

    const macroService = getMacroMonitorSnapshot(config);
    const activeOpsAlertKeys = new Set(activeOpsAlerts.map((a) => a.alert_key));
    if (macroService.configured && macroService.checked_at) {
      for (const mIssue of macroService.issues) {
        if (activeOpsAlertKeys.has(mIssue.key)) continue;
        issues.push({
          severity: "warning",
          area: `macro:${mIssue.lane}`,
          message: mIssue.message,
          action: "Inspect macro.ts9.tools/status or click Check Now in the Corporate Filings Service panel.",
        });
      }
    }

    const hasCritical = issues.some((i) => i.severity === "critical");
    const hasWarning = issues.some((i) => i.severity === "warning");
    const status: "healthy" | "degraded" | "unhealthy" = hasCritical ? "unhealthy" : hasWarning ? "degraded" : "healthy";

    const mem = process.memoryUsage();
    return {
      ok: dbHealth.ok,
      status,
      checked_at: checkedAt,
      started_at: serverStartedAt,
      uptime_seconds: Math.floor(process.uptime()),
      locked: config.apiKey === "" && config.adminApiKey === "",
      scoped_admin_key: Boolean(config.adminApiKey),
      issues,
      ops_alerts_active: activeOpsAlerts.length,
      database: dbHealth,
      runtime: {
        node_version: process.version,
        sse_clients: sseClients,
        memory_mb: {
          rss: Math.round(mem.rss / 1_048_576),
          heap_used: Math.round(mem.heapUsed / 1_048_576),
          heap_total: Math.round(mem.heapTotal / 1_048_576),
        },
      },
      sources: {
        ...sources,
        treasury: "live" as const,
        nyfed_nowcast: "live" as const,
      },
      scheduler: {
        ...sched,
        poll_config: {
          burst_interval_ms: config.burstIntervalMs,
          poll_window_minutes: config.pollWindowMinutes,
        },
      },
      releases: releaseRows,
      fred_boards: fredBoards,
      macro_service: macroService,
      webhooks: webhooksSummary,
      latency,
      ingest_errors: Object.fromEntries(ingestErrors),
      ingest_error_details: errorDetails,
    };
  });

  app.get("/", async () => ({
    name: "US macro feed",
    endpoints: [
      "GET /status",
      "GET /health",
      "GET /dashboard",
      "GET /calendar?from=&to=",
      "GET /calendar.ics?from=&to=",
      "GET /briefing/today",
      "GET /briefing/week",
      "GET /prints/latest",
      "GET /prints/:release?limit=",
      "GET /prints/:release/:period",
      "GET /fomc/latest",
      "GET /fomc/:date",
      "GET /fomc/minutes/latest",
      "GET /fomc/minutes/:date",
      "GET /fed/speeches?limit=",
      "GET /treasury/auctions?term=&limit=",
      "GET /rates/latest",
      "GET /rates/:series?limit=",
      "GET /housing",
      "GET /liquidity",
      "GET /vix?since=",
      "GET /ops/alerts?active=&limit=",
      "GET /stream?releases=&types=&since_id=",
      "POST /webhooks",
      "GET /webhooks",
      "DELETE /webhooks/:id",
      "GET /webhooks/deliveries?status=&limit=",
      "POST /webhooks/deliveries/:id/replay",
      "POST /admin/consensus",
      "POST /admin/calendar",
      "POST /admin/poll/:release",
      "GET /openapi.json",
    ],
    releases: PRINT_RELEASES,
  }));

  app.get("/openapi.json", async (_request, reply) => {
    const spec = await readFile("openapi.json", "utf8");
    return reply.type("application/json").send(spec);
  });

  app.get("/calendar", async (request, reply) => {
    const query = request.query as { from?: string; to?: string };
    const bounds = weekBounds();
    const from = query.from || bounds.from;
    const to = query.to || bounds.to;
    if (!isIsoDate(from) || !isIsoDate(to) || from > to) return reply.code(400).send({ error: "invalid_range" });
    if (Date.parse(to) - Date.parse(from) > 1000 * 60 * 60 * 24 * 400) {
      return reply.code(400).send({ error: "range_too_large" });
    }
    return { from, to, timezone: "America/New_York", entries: await listCalendar(db, from, to) };
  });

  app.get("/calendar.ics", async (request, reply) => {
    const query = request.query as { from?: string; to?: string };
    const today = nyNow();
    const from = query.from || today.toISODate()!;
    const to = query.to || today.plus({ days: 90 }).toISODate()!;
    if (!isIsoDate(from) || !isIsoDate(to) || from > to) return reply.code(400).send({ error: "invalid_range" });
    if (Date.parse(to) - Date.parse(from) > 1000 * 60 * 60 * 24 * 400) {
      return reply.code(400).send({ error: "range_too_large" });
    }
    const entries = await listCalendar(db, from, to);
    const consensusMap = await listConsensusForEntries(db, entries);
    const ics = renderCalendarIcs(entries, consensusMap);
    return reply
      .header("content-disposition", 'inline; filename="us-macro-calendar.ics"')
      .type("text/calendar; charset=utf-8")
      .send(ics);
  });

  app.get("/briefing/today", async () => buildBriefing(db, "today"));

  app.get("/briefing/week", async () => buildBriefing(db, "week"));

  app.get("/treasury/auctions", async (request, reply) => {
    const query = request.query as { term?: string; limit?: string; since?: string };
    if (query.since && !isIsoDate(query.since)) return reply.code(400).send({ error: "invalid_since" });
    const limit = clampHistoryLimit(query.limit);
    return { auctions: await listTreasuryAuctions(db, { term: query.term, limit, since: query.since }) };
  });

  app.get("/rates/latest", async () => ({
    series: RATE_SERIES_META,
    rates: await latestMarketRates(db),
  }));

  app.get("/rates/:series", async (request, reply) => {
    const { series } = request.params as { series: string };
    if (!RATE_SERIES_META[series]) return reply.code(404).send({ error: "unknown_series" });
    const query = request.query as { limit?: string; since?: string };
    if (query.since && !isIsoDate(query.since)) return reply.code(400).send({ error: "invalid_since" });
    const limit = clampHistoryLimit(query.limit);
    return { series, meta: RATE_SERIES_META[series], observations: await listMarketRates(db, series, limit, query.since) };
  });

  app.get("/housing", async (_request, reply) => {
    const snap = await getFredSnapshot<HousingBoardPayload>(db, "housing");
    if (!snap) return reply.code(404).send({ error: "not_available", board: "housing" });
    return {
      board: "housing",
      data_ts: snap.data_ts,
      as_of: snap.as_of,
      updated_at: snap.updated_at,
      series: snap.payload.series,
      missing: snap.payload.missing,
    };
  });

  app.get("/liquidity", async (_request, reply) => {
    const snap = await getFredSnapshot<LiquidityBoardPayload>(db, "liquidity");
    if (!snap) return reply.code(404).send({ error: "not_available", board: "liquidity" });
    return {
      board: "liquidity",
      data_ts: snap.data_ts,
      as_of: snap.as_of,
      updated_at: snap.updated_at,
      levels: snap.payload.levels,
      derived: snap.payload.derived,
      missing: snap.payload.missing,
    };
  });

  app.get("/vix", async (request, reply) => {
    const query = request.query as { since?: string };
    if (query.since && !isIsoDate(query.since)) {
      return reply.code(400).send({ error: "invalid_since" });
    }
    const snap = await getFredSnapshot<VixBoardPayload>(db, "vix");
    if (!snap) return reply.code(404).send({ error: "not_available", board: "vix" });
    const obs = query.since ? snap.payload.obs.filter((o) => o[0] >= query.since!) : snap.payload.obs;
    const lastPt = obs.length ? obs[obs.length - 1] : null;
    return {
      board: "vix",
      sid: snap.payload.sid,
      title: snap.payload.title,
      unit: snap.payload.unit,
      src: snap.payload.src,
      data_ts: snap.data_ts,
      as_of: snap.as_of,
      updated_at: snap.updated_at,
      last: lastPt ? { d: lastPt[0], v: lastPt[1] } : snap.payload.last,
      n: obs.length,
      obs,
    };
  });

  app.get("/ops/alerts", async (request) => {
    const query = request.query as { active?: string; limit?: string };
    const activeOnly = query.active === "true" || query.active === "1";
    const limit = clampLimit(query.limit);
    return { alerts: await listOpsAlerts(db, { activeOnly, limit }) };
  });

  app.get("/prints/latest", async () => ({ prints: await latestPrints(db) }));

  app.get("/prints/:release", async (request, reply) => {
    const { release } = request.params as { release: string };
    if (!isPrintRelease(release)) return reply.code(404).send({ error: "unknown_release" });
    const query = request.query as { limit?: string; since?: string };
    if (query.since && !isIsoDate(query.since)) return reply.code(400).send({ error: "invalid_since" });
    const limit = clampHistoryLimit(query.limit);
    return { release, prints: await listPrints(db, release, limit, query.since) };
  });

  app.get("/prints/:release/:period", async (request, reply) => {
    const { release, period } = request.params as { release: string; period: string };
    if (!isPrintRelease(release) || !isPeriod(period)) return reply.code(404).send({ error: "not_found" });
    const print = await getPrint(db, release, period);
    if (!print) return reply.code(404).send({ error: "not_found" });
    return print;
  });

  app.get("/fomc/latest", async (_request, reply) => {
    const decision = await latestFomc(db);
    if (!decision) return reply.code(404).send({ error: "not_found" });
    return decision;
  });

  app.get("/fomc/minutes/latest", async (_request, reply) => {
    const minutes = await latestFomcMinutes(db);
    if (!minutes) return reply.code(404).send({ error: "not_found" });
    return minutes;
  });

  app.get("/fomc/minutes/:date", async (request, reply) => {
    const { date } = request.params as { date: string };
    if (!isIsoDate(date)) return reply.code(404).send({ error: "not_found" });
    const minutes = await getFomcMinutes(db, date);
    if (!minutes) return reply.code(404).send({ error: "not_found" });
    return minutes;
  });

  app.get("/fomc/:date", async (request, reply) => {
    const { date } = request.params as { date: string };
    if (!isIsoDate(date)) return reply.code(404).send({ error: "not_found" });
    const decision = await getFomc(db, date);
    if (!decision) return reply.code(404).send({ error: "not_found" });
    return decision;
  });

  app.get("/fed/speeches", async (request, reply) => {
    const query = request.query as { limit?: string; since?: string };
    if (query.since && !isIsoDate(query.since)) return reply.code(400).send({ error: "invalid_since" });
    const limit = clampHistoryLimit(query.limit);
    return { speeches: await listFedSpeeches(db, limit, query.since) };
  });

  app.get("/stream", async (request, reply) => {
    const query = request.query as { releases?: string; types?: string; since_id?: string };
    const filter: WebhookFilter = {};
    if (query.releases) {
      filter.releases = query.releases.split(",").map((s) => s.trim()).filter(Boolean);
    }
    if (query.types) {
      filter.event_types = query.types.split(",").map((s) => s.trim()).filter(Boolean);
    }
    const lastIdHeader = request.headers["last-event-id"];
    const rawSince = (Array.isArray(lastIdHeader) ? lastIdHeader[0] : lastIdHeader) ?? query.since_id;
    const sinceSeq = rawSince && /^\d+$/.test(rawSince.trim()) ? Number(rawSince.trim()) : null;

    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    sseClients += 1;
    reply.raw.write(": open\n\n");

    let lastSentSeq = sinceSeq ?? 0;
    const writeEvent = (event: FeedEvent) => {
      if (reply.raw.destroyed || reply.raw.writableEnded) return;
      if (!matchesWebhookFilter(event, filter)) return;
      if (event.seq != null && event.seq <= lastSentSeq) return;
      if (event.seq != null) lastSentSeq = event.seq;
      const idLine = event.id ?? (event.seq != null ? String(event.seq) : null);
      const frame = `${idLine ? `id: ${idLine}\n` : ""}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
      reply.raw.write(frame);
    };

    if (sinceSeq != null) {
      const missed = await listFeedEventsSince(db, sinceSeq, 100).catch(() => []);
      for (const evt of missed) writeEvent(evt);
    }

    feedEvents.on("event", writeEvent);
    const heartbeat = setInterval(() => {
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.write(": heartbeat\n\n");
      }
    }, 15_000);
    request.raw.on("close", () => {
      sseClients = Math.max(0, sseClients - 1);
      clearInterval(heartbeat);
      feedEvents.off("event", writeEvent);
    });
  });

  app.post("/webhooks", async (request, reply) => {
    const config = getConfig();
    if (!config.webhookSecret) {
      return reply.code(503).send({ error: "webhook_secret_missing", message: "Set MACRO_WEBHOOK_SECRET." });
    }
    const body = (request.body as {
      url?: string;
      format?: string;
      filters?: unknown;
      metadata?: Record<string, unknown>;
    } | undefined) ?? {};
    const url = body.url ?? "";
    try {
      await assertPublicHttps(url);
    } catch (error) {
      return reply.code(400).send({ error: "invalid_url", message: error instanceof Error ? error.message : "invalid url" });
    }
    const rawFormat = body.format === undefined ? "json" : body.format;
    if (!isValidWebhookFormat(rawFormat)) {
      return reply.code(400).send({ error: "invalid_format", message: "format must be json, discord, slack, or telegram" });
    }
    const format: WebhookFormat = rawFormat;
    const filters = sanitizeWebhookFilter(body.filters);
    const metadata = body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata) ? body.metadata : {};

    const existing = await listWebhooks(db);
    if (existing.length >= 20) return reply.code(409).send({ error: "webhook_limit" });
    const id = randomUUID();
    try {
      await addWebhook(db, id, url, { format, filters, metadata });
    } catch {
      return reply.code(409).send({ error: "duplicate_url" });
    }
    return reply.code(201).send({ id, url, format, filters, metadata });
  });

  app.get("/webhooks", async () => ({ webhooks: await listWebhooks(db) }));

  app.get("/webhooks/deliveries", async (request) => {
    const query = request.query as { status?: string; limit?: string };
    const status = query.status && ["pending", "delivered", "failed"].includes(query.status) ? query.status : undefined;
    const limit = clampLimit(query.limit);
    return { deliveries: await listWebhookDeliveries(db, { status, limit }) };
  });

  app.post("/webhooks/deliveries/:id/replay", async (request, reply) => {
    const config = getConfig();
    if (!config.webhookSecret) {
      return reply.code(503).send({ error: "webhook_secret_missing", message: "Set MACRO_WEBHOOK_SECRET." });
    }
    const { id } = request.params as { id: string };
    const existing = await getWebhookDelivery(db, id);
    if (!existing) return reply.code(404).send({ error: "not_found" });
    const body = typeof existing.payload === "string" ? existing.payload : JSON.stringify(existing.payload);
    const signature = signatureFor(config.webhookSecret, body);
    await attemptDelivery(db, existing.id, existing.url, body, signature, {
      startingAttempts: existing.attempts,
      retryDelaysMs: [1_000, 4_000],
    });
    const updated = await getWebhookDelivery(db, id);
    return updated ?? existing;
  });

  app.delete("/webhooks/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const removed = await deleteWebhook(db, id);
    if (!removed) return reply.code(404).send({ error: "not_found" });
    return { deleted: id };
  });

  app.post("/admin/consensus", async (request, reply) => {
    const body = request.body as { release?: string; period?: string; metrics?: Record<string, number> } | undefined;
    if (!body?.release || !isPrintRelease(body.release) || !body.period || !isPeriod(body.period) || !body.metrics) {
      return reply.code(400).send({ error: "invalid_body" });
    }
    const metrics: Record<string, number> = {};
    for (const [metric, value] of Object.entries(body.metrics)) {
      if (!RELEASES[body.release].metrics[metric] || typeof value !== "number" || !Number.isFinite(value)) continue;
      metrics[metric] = value;
    }
    if (!Object.keys(metrics).length) return reply.code(400).send({ error: "invalid_metrics" });
    const print = await setConsensus(db, body.release, body.period, metrics);
    if (!print) {
      return {
        release: body.release,
        period: body.period,
        metrics,
        stored_for_upcoming: true,
      };
    }
    return print;
  });

  app.post("/admin/calendar", async (request, reply) => {
    const body = request.body as {
      release?: string;
      period?: string;
      date?: string;
      time?: string;
      agency?: string;
      estimate?: string | null;
    } | undefined;
    if (!body?.release || !RELEASES[body.release] || !body.period || !isPeriod(body.period) || !body.date || !isIsoDate(body.date)) {
      return reply.code(400).send({ error: "invalid_body" });
    }
    const time = body.time && /^\d{2}:\d{2}$/.test(body.time) ? body.time : RELEASES[body.release].time;
    await upsertCalendar(db, [
      {
        release: body.release,
        period: body.period,
        date: body.date,
        time,
        agency: body.agency || RELEASES[body.release].agency,
        estimate: body.estimate ?? null,
        sourceUrl: "admin",
      },
    ]);
    return { release: body.release, period: body.period, date: body.date, time };
  });

  app.post("/admin/poll/:release", async (request, reply) => {
    const { release } = request.params as { release: string };
    const config = getConfig();
    if (release === "speeches") {
      try {
        const result = await pollFedSpeeches(db, true);
        return { release: "speeches", total: result.total, created: result.created.length, speeches: result.created };
      } catch (error) {
        return reply.code(502).send({ error: "poll_failed", message: error instanceof Error ? error.message : String(error) });
      }
    }
    if (release === "treasury") {
      try {
        const result = await pollTreasuryAuctions(db, true);
        return { release: "treasury", total: result.total, created: result.created.length, auctions: result.created };
      } catch (error) {
        return reply.code(502).send({ error: "poll_failed", message: error instanceof Error ? error.message : String(error) });
      }
    }
    if (release === "rates") {
      try {
        const result = await pollMarketRates(db, config);
        return { release: "rates", updated: result.count };
      } catch (error) {
        return reply.code(502).send({ error: "poll_failed", message: error instanceof Error ? error.message : String(error) });
      }
    }
    if (release === "housing" || release === "liquidity" || release === "vix") {
      if (!config.fredApiKey) {
        return reply.code(503).send({ error: "fred_key_missing", message: "Set FRED_API_KEY to poll FRED boards." });
      }
      try {
        if (release === "housing") {
          const result = await pollHousingBoard(db, config, { emitEvents: true });
          return {
            release: "housing",
            status: result.changed ? "captured" : "unchanged",
            created: result.created,
            as_of: result.snapshot.as_of,
            series_count: Object.keys(result.snapshot.payload.series).length,
            missing: result.snapshot.payload.missing,
          };
        }
        if (release === "liquidity") {
          const result = await pollLiquidityBoard(db, config, { emitEvents: true });
          return {
            release: "liquidity",
            status: result.changed ? "captured" : "unchanged",
            created: result.created,
            as_of: result.snapshot.as_of,
            series_count: Object.keys(result.snapshot.payload.levels).length,
            net_last: result.snapshot.payload.derived?.last ?? null,
            missing: result.snapshot.payload.missing,
          };
        }
        const result = await pollVixBoard(db, config, { emitEvents: true });
        return {
          release: "vix",
          status: result.changed ? "captured" : "unchanged",
          created: result.created,
          as_of: result.snapshot.as_of,
          n: result.snapshot.payload.n,
          last: result.snapshot.payload.last,
        };
      } catch (error) {
        return reply.code(502).send({ error: "poll_failed", message: error instanceof Error ? error.message : String(error) });
      }
    }
    if (release === "macro-service") {
      if (!config.macroFilingsUrl) {
        return reply.code(503).send({
          error: "macro_service_unconfigured",
          message: "MACRO_FILINGS_URL is disabled.",
        });
      }
      const snap = await pollMacroMonitor(config);
      if (snap.status === "down") {
        return reply.code(502).send({
          error: "macro_service_down",
          message: snap.error ?? "macro.ts9.tools health check failed",
          macro_service: snap,
        });
      }
      return {
        release: "macro-service",
        status: snap.status,
        latency_ms: snap.latency_ms,
        macro_service: snap,
      };
    }
    if (!RELEASES[release]) return reply.code(404).send({ error: "unknown_release" });
    if (release === "fomc") {
      const body = (request.body as { date?: string; sep?: boolean } | undefined) ?? {};
      const date = body.date && isIsoDate(body.date) ? body.date : nyNow().toISODate()!;
      const isSep = body.sep === true;
      try {
        const { decision, complete } = await pollFomcMeeting(db, date, isSep);
        if (!decision) return reply.code(202).send({ release: "fomc", date, status: "not_available" });
        return { release: "fomc", date, status: complete ? "captured" : "partial_sep_pending", decision };
      } catch (error) {
        return reply.code(502).send({ error: "poll_failed", message: error instanceof Error ? error.message : String(error) });
      }
    }
    if (release === "fomc_minutes") {
      const body = (request.body as { date?: string } | undefined) ?? {};
      const date = body.date && isIsoDate(body.date) ? body.date : nyNow().toISODate()!;
      try {
        const { minutes, created } = await pollFomcMinutesMeeting(db, date);
        if (!minutes) return reply.code(202).send({ release: "fomc_minutes", date, status: "not_available" });
        return { release: "fomc_minutes", date, status: created ? "captured" : "unchanged", minutes };
      } catch (error) {
        return reply.code(502).send({ error: "poll_failed", message: error instanceof Error ? error.message : String(error) });
      }
    }
    const body = (request.body as { period?: string } | undefined) ?? {};
    const targetPeriod = body.period && isPeriod(body.period) ? body.period : undefined;
    const provider = createTradingEconomicsProvider(config);
    try {
      const result = await ingestRelease(db, release, config, provider, "poll", { targetPeriod });
      if (!result) return reply.code(202).send({ release, period: targetPeriod ?? null, status: "not_available" });
      return {
        release,
        status: result.changed ? "captured" : "unchanged",
        created: result.created,
        revised: result.revised,
        print: result.print,
      };
    } catch (error) {
      return reply.code(502).send({ error: "poll_failed", message: error instanceof Error ? error.message : String(error) });
    }
  });

  return app;
}

export interface WebhookDeliveryOptions {
  retryDelaysMs?: number[];
  startingAttempts?: number;
  fetchImpl?: typeof fetch;
  skipPublicCheck?: boolean;
  /**
   * When true, retryable failures persist `next_retry_at` in Postgres and return immediately
   * so `processDueWebhookRetries()` can complete retries durably across restarts.
   */
  durable?: boolean;
}

const DEFAULT_WEBHOOK_RETRY_DELAYS = [1_000, 4_000, 15_000];
const DURABLE_BACKOFF_MS = [5_000, 20_000, 60_000, 180_000];

export async function deliverWebhooks(
  db: Db,
  secret: string,
  event: FeedEvent,
  options?: WebhookDeliveryOptions,
): Promise<void> {
  if (!secret) return;
  const hooks = await listWebhooks(db);
  if (!hooks.length) return;
  const eventKey = event.release
    ? `${event.release}:${event.period ?? ""}`
    : event.board
      ? `fred:${event.board}:${event.data_ts ?? ""}`
      : event.meeting_date ?? event.speech_id ?? event.cusip ?? event.at;

  const matchingHooks = hooks.filter((hook) => matchesWebhookFilter(event, hook.filters, hook.format));
  if (!matchingHooks.length) return;

  await Promise.all(
    matchingHooks.map(async (hook) => {
      const deliveryId = randomUUID();
      const body = formatWebhookPayload(event, hook.format, hook.metadata);
      const signature = signatureFor(secret, body);
      const storedPayload = hook.format === "json" ? event : JSON.parse(body);
      await createWebhookDelivery(db, {
        id: deliveryId,
        webhook_id: hook.id,
        url: hook.url,
        format: hook.format,
        event_type: event.type,
        event_key: eventKey,
        payload: storedPayload,
      });
      if (options?.durable) {
        await attemptDurableOnce(db, deliveryId, hook.url, body, signature, 0, options);
      } else {
        await attemptDelivery(db, deliveryId, hook.url, body, signature, options);
      }
    }),
  );
}

/**
 * Drains durable Postgres-scheduled webhook retries whose `next_retry_at <= now()`.
 */
export async function processDueWebhookRetries(
  db: Db,
  secret: string,
  options?: Pick<WebhookDeliveryOptions, "fetchImpl" | "skipPublicCheck" | "retryDelaysMs">,
): Promise<number> {
  if (!secret) return 0;
  const due = await listDueWebhookDeliveries(db, 25);
  let processed = 0;
  for (const delivery of due) {
    const body = typeof delivery.payload === "string" ? delivery.payload : JSON.stringify(delivery.payload);
    const signature = signatureFor(secret, body);
    await attemptDurableOnce(db, delivery.id, delivery.url, body, signature, delivery.attempts, options);
    processed += 1;
  }
  return processed;
}

async function attemptDurableOnce(
  db: Db,
  deliveryId: string,
  url: string,
  body: string,
  signature: string,
  startingAttempts: number,
  options?: Pick<WebhookDeliveryOptions, "fetchImpl" | "skipPublicCheck" | "retryDelaysMs">,
): Promise<void> {
  const backoff = options?.retryDelaysMs ?? DURABLE_BACKOFF_MS;
  const attempts = startingAttempts + 1;
  let lastStatus: number | null = null;
  let lastError: string | null = null;
  let retryable = true;

  try {
    const status = await postSigned(url, body, signature, options?.fetchImpl ?? fetch, options?.skipPublicCheck === true);
    lastStatus = status;
    if (status >= 200 && status < 300) {
      await updateWebhookDelivery(db, deliveryId, {
        status: "delivered",
        attempts,
        http_status: status,
        last_error: null,
        delivered_at: new Date().toISOString(),
        next_retry_at: null,
      });
      return;
    }
    lastError = `HTTP ${status}`;
    retryable = status === 408 || status === 429 || status >= 500;
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
  }

  const nextDelay = retryable && attempts <= backoff.length ? backoff[attempts - 1] : null;
  if (nextDelay != null) {
    await updateWebhookDelivery(db, deliveryId, {
      status: "pending",
      attempts,
      http_status: lastStatus,
      last_error: lastError,
      next_retry_at: new Date(Date.now() + nextDelay).toISOString(),
    });
  } else {
    await updateWebhookDelivery(db, deliveryId, {
      status: "failed",
      attempts,
      http_status: lastStatus,
      last_error: lastError ?? "delivery_failed",
      next_retry_at: null,
    });
  }
}

async function attemptDelivery(
  db: Db,
  deliveryId: string,
  url: string,
  body: string,
  signature: string,
  options?: WebhookDeliveryOptions,
): Promise<void> {
  const delays = options?.retryDelaysMs ?? DEFAULT_WEBHOOK_RETRY_DELAYS;
  let attempts = options?.startingAttempts ?? 0;
  let lastStatus: number | null = null;
  let lastError: string | null = null;

  for (let i = 0; i <= delays.length; i += 1) {
    attempts += 1;
    try {
      const status = await postSigned(url, body, signature, options?.fetchImpl ?? fetch, options?.skipPublicCheck === true);
      lastStatus = status;
      if (status >= 200 && status < 300) {
        await updateWebhookDelivery(db, deliveryId, {
          status: "delivered",
          attempts,
          http_status: status,
          last_error: null,
          delivered_at: new Date().toISOString(),
          next_retry_at: null,
        });
        return;
      }
      lastError = `HTTP ${status}`;
      const retryable = status === 408 || status === 429 || status >= 500;
      if (!retryable) break;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }

    if (i < delays.length) {
      await updateWebhookDelivery(db, deliveryId, {
        status: "pending",
        attempts,
        http_status: lastStatus,
        last_error: lastError,
        next_retry_at: new Date(Date.now() + delays[i]).toISOString(),
      });
      await new Promise((resolve) => setTimeout(resolve, delays[i]));
    }
  }

  await updateWebhookDelivery(db, deliveryId, {
    status: "failed",
    attempts,
    http_status: lastStatus,
    last_error: lastError ?? "delivery_failed",
    next_retry_at: null,
  });
}

async function postSigned(
  url: string,
  body: string,
  signature: string,
  fetchImpl: typeof fetch = fetch,
  skipPublicCheck = false,
): Promise<number> {
  let current = skipPublicCheck ? new URL(url) : await assertPublicHttps(url);
  for (let hop = 0; hop < 3; hop += 1) {
    const response = await fetchImpl(current, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "x-macro-signature": signature,
        "user-agent": "us-macro-feed/1.0",
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) return response.status;
      const nextUrl = new URL(location, current).toString();
      current = skipPublicCheck ? new URL(nextUrl) : await assertPublicHttps(nextUrl);
      continue;
    }
    await response.body?.cancel();
    return response.status;
  }
  throw new Error("Too many redirects");
}

export async function assertPublicHttps(raw: string): Promise<URL> {
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:") throw new Error("Webhook URL must use https");
  if (parsed.username || parsed.password) throw new Error("Webhook URL cannot include credentials");
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Webhook host is not public");
  }
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error("Webhook host does not resolve to a public address");
  }
  return parsed;
}

function isPrivateAddress(ip: string): boolean {
  let normalized = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "::" || normalized === "::1" || normalized.startsWith("fc") || normalized.startsWith("fd") || normalized.startsWith("fe80:")) {
    return true;
  }
  // Unwrap IPv4-mapped IPv6 addresses (dotted "::ffff:127.0.0.1" or hex "::ffff:7f00:1")
  if (normalized.startsWith("::ffff:")) {
    const rest = normalized.slice(7);
    if (rest.includes(".")) {
      normalized = rest;
    } else {
      const parts = rest.split(":");
      if (parts.length === 2) {
        const hi = parseInt(parts[0], 16);
        const lo = parseInt(parts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          normalized = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        }
      }
    }
  }
  if (!normalized.includes(".")) return false;
  const [a, b] = normalized.split(".").map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return true;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isAdminRoute(method: string, path: string): boolean {
  if (path.startsWith("/admin/")) return true;
  if (method === "POST" && path === "/webhooks") return true;
  if (method === "DELETE" && path.startsWith("/webhooks/")) return true;
  if (method === "POST" && /^\/webhooks\/deliveries\/[^/]+\/replay$/.test(path)) return true;
  return false;
}

function keysMatch(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

function allow(key: string, limitPerMin = 180): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((stamp) => now - stamp < 60_000);
  if (recent.length >= limitPerMin) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  return true;
}

function clampLimit(value: string | undefined): number {
  const parsed = Number(value ?? 24);
  if (!Number.isFinite(parsed) || parsed < 1) return 24;
  return Math.min(100, Math.floor(parsed));
}

function clampHistoryLimit(value: string | undefined): number {
  const parsed = Number(value ?? 24);
  if (!Number.isFinite(parsed) || parsed < 1) return 24;
  return Math.min(10000, Math.floor(parsed));
}

function flag(value: string): "configured" | "needs_key" {
  return value ? "configured" : "needs_key";
}

export function signatureFor(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export type { AppConfig };

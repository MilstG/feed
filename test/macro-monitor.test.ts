import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDatabase, type Db } from "../src/db.js";
import {
  evaluateMacroHealthPayload,
  getMacroMonitorSnapshot,
  pollMacroMonitor,
  resetMacroMonitorState,
} from "../src/macro-monitor.js";
import { evaluateOpsAlerts } from "../src/ops-alerts.js";
import { buildServer } from "../src/server.js";
import { listOpsAlerts, seedIfEmpty } from "../src/store.js";

function makeHealthyPayload(nowMs = Date.UTC(2026, 11, 25, 1, 0, 0)) {
  return {
    ok: true,
    status: "ok",
    version: "0.1.0",
    uptimeSec: 3600,
    rssMb: 182,
    ingest: { enabled: true, whale: true, insiders: true, congress: true },
    roster: { count: 102, source: "remote", updatedAt: nowMs - 10 * 60_000, lastError: null },
    webhooks: { configured: true, signed: true },
    whale: { watchedFunds: 11, quarters: ["2025Q3", "2025Q4"], windowState: "QUIET", busy: false },
    insiders: { ready: true, done: 8140, queued: 0, tx: 31690, names: 1220, busy: false },
    congress: {
      ready: true,
      filings: 4200,
      ptr: 2900,
      tx: 22792,
      ocr: 150,
      lastSync: nowMs - 2 * 60 * 60_000,
      senateLastSync: nowMs - 1 * 60 * 60_000,
      busy: false,
    },
    db: {
      files: {
        "whale13f.db": { exists: true, bytes: 310_000_000, ok: true },
        "whale.json": { exists: true, bytes: 6_600_000, ok: true },
        "insiders.db": { exists: true, bytes: 9_200_000, ok: true },
        "congress.db": { exists: true, bytes: 5_700_000, ok: true },
      },
    },
  };
}

describe("Corporate Filings Service (macro.ts9.tools) monitor", () => {
  let db: Db;
  let app: FastifyInstance;
  const origMacroUrl = process.env.MACRO_FILINGS_URL;

  beforeAll(async () => {
    process.env.MACRO_API_KEY = "test-key";
    process.env.MACRO_WEBHOOK_SECRET = "test-webhook-secret";
    delete process.env.DATABASE_URL;
    delete process.env.MACRO_FILINGS_URL;
    db = await openDatabase({ memory: true });
    await seedIfEmpty(db);
    app = buildServer(db);
  });

  afterEach(() => {
    resetMacroMonitorState();
    if (origMacroUrl === undefined) delete process.env.MACRO_FILINGS_URL;
    else process.env.MACRO_FILINGS_URL = origMacroUrl;
  });

  afterAll(async () => {
    resetMacroMonitorState();
    await app.close();
    await db.close();
  });

  it("evaluates a healthy macro.ts9.tools payload across all 5 lanes", () => {
    const nowMs = Date.UTC(2026, 11, 25, 1, 0, 0);
    const snap = evaluateMacroHealthPayload("https://macro.ts9.tools", makeHealthyPayload(nowMs), {
      checkedAt: new Date(nowMs).toISOString(),
      latencyMs: 142,
      httpStatus: 200,
      nowMs,
    });

    expect(snap.status).toBe("ok");
    expect(snap.configured).toBe(true);
    expect(snap.latency_ms).toBe(142);
    expect(snap.rss_mb).toBe(182);
    expect(snap.ingest_enabled).toBe(true);
    expect(snap.issues).toEqual([]);
    expect(snap.lanes.map((l) => [l.lane, l.status])).toEqual([
      ["funds", "ok"],
      ["insiders", "ok"],
      ["congress", "ok"],
      ["roster", "ok"],
      ["webhooks", "ok"],
    ]);
  });

  it("flags paused pollers, stale congress syncs, insiders backlog, roster errors, and unsigned webhooks", () => {
    const nowMs = Date.UTC(2026, 11, 25, 1, 0, 0);
    const raw = makeHealthyPayload(nowMs);
    raw.ingest.whale = false;
    raw.insiders.queued = 420;
    raw.congress.lastSync = nowMs - 40 * 60 * 60_000;
    raw.congress.senateLastSync = nowMs - 30 * 60 * 60_000;
    raw.roster.lastError = "upstream 502";
    raw.webhooks.signed = false;

    const snap = evaluateMacroHealthPayload("https://macro.ts9.tools", raw, {
      checkedAt: new Date(nowMs).toISOString(),
      latencyMs: 210,
      httpStatus: 200,
      nowMs,
    });

    expect(snap.status).toBe("degraded");
    expect(snap.lanes.find((l) => l.lane === "funds")?.status).toBe("paused");
    expect(snap.lanes.find((l) => l.lane === "insiders")?.status).toBe("degraded");
    expect(snap.lanes.find((l) => l.lane === "congress")?.status).toBe("degraded");
    expect(snap.lanes.find((l) => l.lane === "roster")?.status).toBe("degraded");
    expect(snap.lanes.find((l) => l.lane === "webhooks")?.status).toBe("degraded");
    expect(snap.issues.map((i) => i.key).sort()).toEqual([
      "macro_service:congress_stale",
      "macro_service:funds_paused",
      "macro_service:insiders_backlog",
      "macro_service:roster",
      "macro_service:webhooks",
    ]);
  });

  it("marks status down when a filings DB is not ready or remote reports ok:false", () => {
    const nowMs = Date.UTC(2026, 11, 25, 1, 0, 0);
    const raw = makeHealthyPayload(nowMs);
    raw.insiders.ready = false;

    const snap = evaluateMacroHealthPayload("https://macro.ts9.tools", raw, {
      checkedAt: new Date(nowMs).toISOString(),
      latencyMs: 95,
      httpStatus: 200,
      nowMs,
    });

    expect(snap.status).toBe("down");
    expect(snap.lanes.find((l) => l.lane === "insiders")?.status).toBe("down");
    expect(snap.issues.find((i) => i.key === "macro_service:insiders")?.severity).toBe("critical");

    const okFalseRaw = makeHealthyPayload(nowMs);
    okFalseRaw.ok = false;
    const snap2 = evaluateMacroHealthPayload("https://macro.ts9.tools", okFalseRaw, {
      checkedAt: new Date(nowMs + 60_000).toISOString(),
      latencyMs: 80,
      httpStatus: 200,
      nowMs: nowMs + 60_000,
    });
    expect(snap2.status).toBe("down");
    expect(snap2.consecutive_failures).toBe(1);
    expect(snap2.issues.find((i) => i.key === "macro_service:unhealthy")?.severity).toBe("critical");
  });

  it("tracks failure streaks, fires ops alert on 3rd failure, and auto-resolves on recovery", async () => {
    const nowMs = Date.UTC(2026, 11, 25, 1, 0, 0);
    const okFetch = (async () =>
      new Response(JSON.stringify(makeHealthyPayload(nowMs)), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const failFetch = (async () => new Response("bad gateway", { status: 502 })) as typeof fetch;

    const webhooksSent: string[] = [];
    const webhookFetch = (async (_url, init) => {
      webhooksSent.push(String(init?.body ?? ""));
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    // Seed an initial healthy snapshot so we also test lane degradation on outage
    const initial = await pollMacroMonitor({ macroFilingsUrl: "https://macro.ts9.tools" }, { fetchImpl: okFetch, nowMs });
    expect(initial.status).toBe("ok");

    // Failures 1 and 2 should not fire ops alerts yet
    const fail1 = await pollMacroMonitor({ macroFilingsUrl: "https://macro.ts9.tools" }, { fetchImpl: failFetch, nowMs: nowMs + 60_000 });
    expect(fail1.status).toBe("down");
    expect(fail1.consecutive_failures).toBe(1);
    expect(fail1.lanes.every((l) => l.status === "down")).toBe(true);
    const eval1 = await evaluateOpsAlerts(db, { opsWebhookUrl: "https://ops.example/hook" }, { fetchImpl: webhookFetch });
    expect(eval1.fired).toHaveLength(0);

    const fail2 = await pollMacroMonitor({ macroFilingsUrl: "https://macro.ts9.tools" }, { fetchImpl: failFetch, nowMs: nowMs + 120_000 });
    expect(fail2.consecutive_failures).toBe(2);
    const eval2 = await evaluateOpsAlerts(db, { opsWebhookUrl: "https://ops.example/hook" }, { fetchImpl: webhookFetch });
    expect(eval2.fired).toHaveLength(0);

    // 3rd consecutive failure fires ops alert + dispatches webhook
    const fail3 = await pollMacroMonitor({ macroFilingsUrl: "https://macro.ts9.tools" }, { fetchImpl: failFetch, nowMs: nowMs + 180_000 });
    expect(fail3.consecutive_failures).toBe(3);
    const eval3 = await evaluateOpsAlerts(db, { opsWebhookUrl: "https://ops.example/hook" }, { fetchImpl: webhookFetch });
    expect(eval3.fired.map((a) => a.alert_key)).toContain("macro_service:down");
    expect(webhooksSent).toHaveLength(1);

    // /health surfaces the issue as warning (degraded), never marking feed.milst.app itself unhealthy
    const healthRes = await app.inject({ method: "GET", url: "/health" });
    expect(healthRes.statusCode).toBe(200);
    const healthBody = healthRes.json();
    expect(healthBody.ok).toBe(true);
    expect(healthBody.status).toBe("degraded");
    expect(healthBody.macro_service.status).toBe("down");
    const macroIssues = healthBody.issues.filter((i: { area: string }) => i.area === "macro:macro_service");
    expect(macroIssues).toHaveLength(1);
    expect(macroIssues[0].severity).toBe("warning");

    // Recovery resets streak and auto-resolves the ops alert
    const recovered = await pollMacroMonitor({ macroFilingsUrl: "https://macro.ts9.tools" }, { fetchImpl: okFetch, nowMs: nowMs + 240_000 });
    expect(recovered.status).toBe("ok");
    expect(recovered.consecutive_failures).toBe(0);
    const eval4 = await evaluateOpsAlerts(db, { opsWebhookUrl: "https://ops.example/hook" }, { fetchImpl: webhookFetch });
    expect(eval4.resolved).toContain("macro_service:down");

    const openAlerts = await listOpsAlerts(db, { activeOnly: true });
    expect(openAlerts.some((a) => a.alert_key === "macro_service:down")).toBe(false);
  });

  it("handles unconfigured mode and exposes /status UI panel + /admin/poll/macro-service auth", async () => {
    const unconf = await pollMacroMonitor({ macroFilingsUrl: "" });
    expect(unconf.configured).toBe(false);
    expect(unconf.status).toBe("unconfigured");
    expect(getMacroMonitorSnapshot({ macroFilingsUrl: "" }).status).toBe("unconfigured");

    const statusRes = await app.inject({ method: "GET", url: "/status" });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.body).toContain("Corporate Filings Service");
    expect(statusRes.body).toContain("macro-svc-panel");
    expect(statusRes.body).toContain("macro-svc-check-btn");

    // Requires auth
    const unauth = await app.inject({ method: "POST", url: "/admin/poll/macro-service" });
    expect(unauth.statusCode).toBe(401);

    // Returns 503 cleanly when explicitly disabled via MACRO_FILINGS_URL=off
    process.env.MACRO_FILINGS_URL = "off";
    const disabledRes = await app.inject({
      method: "POST",
      url: "/admin/poll/macro-service",
      headers: { "x-api-key": "test-key" },
    });
    expect(disabledRes.statusCode).toBe(503);
    expect(disabledRes.json().error).toBe("macro_service_unconfigured");
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../src/db.js";
import { clearIngestError, recordIngestError } from "../src/ingest.js";
import { buildServer, deliverWebhooks } from "../src/server.js";
import { addWebhook, seedIfEmpty } from "../src/store.js";
import type { FastifyInstance } from "fastify";

describe("System Health API and /status UI", () => {
  let db: Db;
  let app: FastifyInstance;

  beforeAll(async () => {
    process.env.MACRO_API_KEY = "test-key";
    process.env.MACRO_WEBHOOK_SECRET = "test-webhook-secret";
    delete process.env.DATABASE_URL;
    db = await openDatabase({ memory: true });
    await seedIfEmpty(db);
    app = buildServer(db);
  });

  afterAll(async () => {
    clearIngestError("cpi");
    await app.close();
    await db.close();
  });

  it("serves the Health Dashboard HTML at /status without requiring an API key and redirects /health/ui", async () => {
    const res = await app.inject({ method: "GET", url: "/status" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain("US Macro Feed — System Health");
    expect(res.body).toContain("Release Pipeline");
    expect(res.body).toContain("Upstream Data Sources");
    expect(res.body).toContain("Webhook Health");

    const redirect = await app.inject({ method: "GET", url: "/health/ui" });
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toBe("/status");
  });

  it("returns enriched /health diagnostics with database ping, counts, releases, runtime, and issues", async () => {
    clearIngestError("cpi");
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.ok).toBe(true);
    expect(["healthy", "degraded"]).toContain(body.status);
    expect(body.checked_at).toBeTypeOf("string");
    expect(body.uptime_seconds).toBeTypeOf("number");
    expect(body.database).toMatchObject({
      ok: true,
      engine: "pglite",
    });
    expect(body.database.ping_ms).toBeTypeOf("number");
    expect(body.database.counts.prints).toBeGreaterThan(0);
    expect(body.database.counts.calendar_entries).toBeGreaterThan(0);
    expect(body.runtime.memory_mb.rss).toBeGreaterThan(0);
    expect(body.runtime.sse_clients).toBe(0);
    expect(Array.isArray(body.releases)).toBe(true);
    expect(body.releases.some((r: { release: string }) => r.release === "cpi")).toBe(true);
    expect(body.webhooks).toMatchObject({
      configured: true,
      subscriptions: 0,
      delivered_24h: 0,
      failed_24h: 0,
      pending: 0,
    });
  });

  it("surfaces degraded status, redacted ingest errors, and failed webhook counts in /health", async () => {
    recordIngestError("cpi", new Error("BLS upstream 503 for ?registrationkey=supersecret123"));
    await addWebhook(db, "hook-health-1", "https://example.com/hook");
    const badFetch = (async () => new Response("fail", { status: 500 })) as typeof fetch;
    await deliverWebhooks(
      db,
      "test-webhook-secret",
      { type: "print", release: "cpi", period: "2026-12", created: true, at: new Date().toISOString() },
      { retryDelaysMs: [], fetchImpl: badFetch, skipPublicCheck: true },
    );

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.ok).toBe(true);
    expect(body.status).toBe("degraded");
    expect(body.ingest_errors.cpi).toContain("registrationkey=***");
    expect(body.ingest_errors.cpi).not.toContain("supersecret123");
    expect(body.ingest_error_details[0]).toMatchObject({
      key: "cpi",
      count: 1,
    });
    expect(body.webhooks.subscriptions).toBe(1);
    expect(body.webhooks.failed_24h).toBe(1);

    const cpiRow = body.releases.find((r: { release: string }) => r.release === "cpi");
    expect(cpiRow.error).toContain("BLS upstream 503");

    const areas = body.issues.map((i: { area: string }) => i.area);
    expect(areas).toContain("cpi");
    expect(areas).toContain("webhooks");

    clearIngestError("cpi");
  });
});

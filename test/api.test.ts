import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../src/db.js";
import { buildServer } from "../src/server.js";
import { listPrints, publishLatest, replaceHistory, seedIfEmpty } from "../src/store.js";
import type { FastifyInstance } from "fastify";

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
  await app.close();
  await db.close();
});

describe("HTTP API", () => {
  it("locks every data route until the API key exists, and leaves health open", async () => {
    delete process.env.MACRO_API_KEY;
    const locked = await app.inject({ method: "GET", url: "/prints/latest" });
    expect(locked.statusCode).toBe(503);
    expect(locked.json().error).toBe("api_locked");
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json().ok).toBe(true);
    expect(health.json().sources.bea).toBe("needs_key");
    process.env.MACRO_API_KEY = "test-key";
    const missing = await app.inject({ method: "GET", url: "/prints/latest" });
    expect(missing.statusCode).toBe(401);
  });

  it("returns seeded prints, the calendar, and the December 2026 FOMC decision", async () => {
    const headers = { "x-api-key": "test-key" };
    const jobs = await app.inject({ method: "GET", url: "/prints/jobs/2026-11", headers });
    expect(jobs.statusCode).toBe(200);
    expect(jobs.json().metrics.unemployment.actual).toBe(4);
    expect(jobs.json().metrics.nfp.actual).toBeTypeOf("number");
    expect(jobs.json().metrics.nfp.prior).toBeTypeOf("number");

    const pce = await app.inject({ method: "GET", url: "/prints/pce/2026-10", headers });
    expect(pce.json().metrics).toMatchObject({
      headline_mm: { actual: 0.3 },
      core_mm: { actual: 0.3 },
      headline_yy: { actual: 3.8 },
      core_yy: { actual: 3.3 },
      spending_mm: { actual: 0.3 },
    });

    const retail = await app.inject({ method: "GET", url: "/prints/retail/2026-11", headers });
    expect(retail.json().metrics.control_mm.actual).toBe(0.7);
    expect(retail.json().metrics.headline_mm.actual).toBe(0);

    const gdp = await app.inject({ method: "GET", url: "/prints/gdp/2026-Q3", headers });
    expect(gdp.json().estimate).toBe("second");
    expect(gdp.json().metrics.real_qq_saar.actual).toBe(4.3);
    expect(gdp.json().metrics.core_pce_qq.actual).toBe(2.5);

    const latest = await app.inject({ method: "GET", url: "/prints/latest", headers });
    expect(latest.json().prints.map((print: { release: string }) => print.release).sort()).toEqual(
      ["cpi", "eci", "gdp", "jobs", "jolts", "pce", "ppi", "retail"].sort(),
    );

    const calendar = await app.inject({
      method: "GET",
      url: "/calendar?from=2026-12-14&to=2026-12-18",
      headers,
    });
    const entries = calendar.json().entries as Array<{ release: string; date: string }>;
    expect(entries.some((entry) => entry.release === "retail" && entry.date === "2026-12-16")).toBe(true);
    expect(entries.some((entry) => entry.release === "claims" && entry.date === "2026-12-17")).toBe(true);

    const fomc = await app.inject({ method: "GET", url: "/fomc/2026-12-09", headers });
    expect(fomc.json()).toMatchObject({
      target_low: 4,
      target_high: 4.25,
      change_bps: 25,
      vote_for: 12,
      vote_against: 0,
    });
    expect(fomc.json().sep.medians.gdp["2026"]).toBe(2.9);
    expect(fomc.json().sep.medians.core_pce.longer_run).toBeNull();

    const spec = await app.inject({ method: "GET", url: "/openapi.json", headers });
    expect(spec.statusCode).toBe(200);
    expect(spec.json().openapi).toBe("3.0.3");
  });

  it("stores an admin consensus override and rejects a non-public webhook", async () => {
    const headers = { "x-api-key": "test-key" };
    const updated = await app.inject({
      method: "POST",
      url: "/admin/consensus",
      headers,
      payload: { release: "cpi", period: "2026-11", metrics: { headline_mm: 0.2 } },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().metrics.headline_mm.consensus).toBe(0.2);

    const webhook = await app.inject({
      method: "POST",
      url: "/webhooks",
      headers,
      payload: { url: "http://example.com/hook" },
    });
    expect(webhook.statusCode).toBe(400);

    const local = await app.inject({
      method: "POST",
      url: "/webhooks",
      headers,
      payload: { url: "https://127.0.0.1/hook" },
    });
    expect(local.statusCode).toBe(400);
  });

  it("records a revised prior when the next release changes the previous actual", async () => {
    await publishLatest(
      db,
      "cpi",
      [
        { period: "2026-10", values: { headline_mm: 0.2 } },
        { period: "2026-11", values: { headline_mm: 0.4 } },
      ],
      "bls",
    );
    const result = await publishLatest(
      db,
      "cpi",
      [
        { period: "2026-10", values: { headline_mm: 0.2 } },
        { period: "2026-11", values: { headline_mm: 0.3 } },
        { period: "2026-12", values: { headline_mm: 0.1 } },
      ],
      "bls",
    );
    expect(result.created).toBe(true);
    expect(result.revised).toBe(true);
    expect(result.print?.metrics.headline_mm.prior).toBe(0.4);
    expect(result.print?.metrics.headline_mm.revised_prior).toBe(0.3);
    const october = await app.inject({
      method: "GET",
      url: "/prints/cpi/2026-11",
      headers: { "x-api-key": "test-key" },
    });
    expect(october.json().metrics.headline_mm.actual).toBe(0.3);
  });

  it("filters prints accurately across monthly, quarterly, and weekly periods and preserves live released_at", async () => {
    await replaceHistory(
      db,
      "cpi",
      [
        { period: "2020-01", values: { headline_mm: 0.1 }, releasedAt: "2020-02-13T13:30:00.000Z" },
        { period: "2020-02", values: { headline_mm: 0.2 }, releasedAt: "2020-03-11T12:30:00.000Z" },
      ],
      "bls",
    );
    await replaceHistory(
      db,
      "cpi",
      [{ period: "2020-01", values: { headline_mm: 0.1 }, releasedAt: "2020-02-14T13:30:00.000Z" }],
      "bls",
    );
    const cpiRows = await listPrints(db, "cpi", 50, "2020-01-15");
    expect(cpiRows.some((r) => r.period === "2020-01")).toBe(true);
    expect(cpiRows.find((r) => r.period === "2020-01")?.released_at).toBe("2020-02-13T13:30:00.000Z");

    await replaceHistory(
      db,
      "gdp",
      [
        { period: "2020-Q1", values: { real_qq_saar: -5.0 } },
        { period: "2020-Q3", values: { real_qq_saar: 33.4 } },
      ],
      "bea",
    );
    const gdpRows = await listPrints(db, "gdp", 50, "2020-07-01");
    expect(gdpRows.some((r) => r.period === "2020-Q1")).toBe(false);
    expect(gdpRows.some((r) => r.period === "2020-Q3")).toBe(true);
  });
});

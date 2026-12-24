import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDatabase, type Db } from "../src/db.js";
import type { FeedEvent } from "../src/events.js";
import { matchesWebhookFilter } from "../src/formatters.js";
import {
  HOUSING_SERIES,
  buildLiquidityDerived,
  dressHousingSeries,
  fetchVixBoard,
  housingStaleAge,
  lastH41ReleaseMs,
} from "../src/fred-boards.js";
import { pollHousingBoard, pollLiquidityBoard, pollVixBoard } from "../src/ingest.js";
import { buildServer, deliverWebhooks } from "../src/server.js";
import { addWebhook, listWebhookDeliveries } from "../src/store.js";

function makeFredMock(seriesData: Record<string, Array<{ date: string; value: string }>>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const sid = url.searchParams.get("series_id") ?? "";
    const obs = seriesData[sid];
    if (!obs) {
      return new Response(JSON.stringify({ error_message: `unknown ${sid}` }), { status: 404 });
    }
    return new Response(JSON.stringify({ observations: obs }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

describe("FRED board transforms", () => {
  it("computes H.4.1 net liquidity, % GDP, YTD drain attribution, QT end, and SOFR-IORB spread", () => {
    const derived = buildLiquidityDerived({
      assets: [
        ["2025-12-31", 6800],
        ["2026-01-07", 6810],
        ["2026-01-14", 6825],
      ],
      tga: [
        ["2025-12-31", 700],
        ["2026-01-07", 750],
        ["2026-01-14", 800],
      ],
      rrp: [
        ["2025-12-31", 100],
        ["2026-01-07", 60],
        ["2026-01-14", 25],
      ],
      gdp: [["2025-10-01", 30000]],
      ust: [
        ["2025-12-31", 4300],
        ["2026-01-14", 4320],
      ],
      agency: [
        ["2025-12-31", 2.3],
        ["2026-01-14", 2.3],
      ],
      mbs: [
        ["2025-12-31", 2200],
        ["2026-01-14", 2180],
      ],
      sofr: [
        ["2026-01-13", 4.32],
        ["2026-01-14", 4.35],
      ],
      iorb: [
        ["2026-01-01", 4.4],
      ],
    });

    expect(derived).not.toBeNull();
    // Net = 6825 - 800 - 25 = 6000; 6000 / 30000 = 20.00%
    expect(derived!.last).toEqual({ d: "2026-01-14", v: 6000, pctGdp: 20 });
    expect(derived!.prev).toEqual({ d: "2026-01-07", v: 6000 });
    expect(derived!.ytd.from).toBe("2025-12-31");
    expect(derived!.ytd.net).toBe(0);

    const tgaItem = derived!.ytd.items.find((i) => i.k === "tga");
    // TGA rose +100 => drain => effect = -100
    expect(tgaItem).toMatchObject({ delta: 100, effect: -100 });
    const rrpItem = derived!.ytd.items.find((i) => i.k === "rrp");
    // RRP fell -75 => liquidity release => effect = +75
    expect(rrpItem).toMatchObject({ delta: -75, effect: 75 });

    // SOFR - IORB in bps: (4.35 - 4.40) * 100 = -5
    expect(derived!.sofrIorb).toEqual([
      ["2026-01-13", -8],
      ["2026-01-14", -5],
    ]);
  });

  it("dresses housing series and flags discontinued series via housingStaleAge", () => {
    const rateDef = HOUSING_SERIES.find((d) => d.k === "rate30")!;
    const dressed = dressHousingSeries(rateDef, [
      ["2025-01-09", 6.93],
      ["2026-01-08", 6.25],
      ["2026-01-15", 6.18],
    ]);
    expect(dressed.last).toEqual({ d: "2026-01-15", v: 6.18 });
    expect(dressed.wow).toEqual({ v: 6.25, diff: -0.07 });
    expect(dressed.yoy?.v).toBe(6.93);
    expect(dressed.lo).toEqual({ d: "2026-01-15", v: 6.18 });
    expect(dressed.hi).toEqual({ d: "2025-01-09", v: 6.93 });

    const nowMs = Date.parse("2026-01-20T12:00:00Z");
    expect(housingStaleAge({ freq: "w" }, "2026-01-15", nowMs)).toBe(0);
    expect(housingStaleAge({ freq: "w" }, "2025-10-01", nowMs)).toBeGreaterThan(60);
    expect(housingStaleAge({ freq: "d" }, "2025-11-01", nowMs)).toBeGreaterThan(30);
  });

  it("parses VIXCLS with missing-dot filtering and 1..200 range guard", async () => {
    const mockFetch = makeFredMock({
      VIXCLS: [
        { date: "2024-01-02", value: "." },
        { date: "2024-01-03", value: "0.2" },
        { date: "2024-01-04", value: "14.13" },
        { date: "2024-01-05", value: "250.0" },
        { date: "2024-01-08", value: "13.08" },
      ],
    });
    const { payload, sig } = await fetchVixBoard({ fredApiKey: "test-fred" }, { fetchImpl: mockFetch });
    expect(payload.n).toBe(2);
    expect(payload.obs).toEqual([
      ["2024-01-04", 14.13],
      ["2024-01-08", 13.08],
    ]);
    expect(payload.last).toEqual({ d: "2024-01-08", v: 13.08 });
    expect(sig).toBe("VIXCLS:2024-01-08:13.08:2");
  });

  it("computes the most recent Thursday 16:45 America/New_York release instant across EST and EDT", () => {
    // 2026-01-15 is Thursday in EST (-05:00): 16:45 ET = 21:45 UTC
    const beforeEst = Date.parse("2026-01-15T21:30:00Z");
    expect(new Date(lastH41ReleaseMs(beforeEst)).toISOString()).toBe("2026-01-08T21:45:00.000Z");

    const afterEst = Date.parse("2026-01-15T21:50:00Z");
    expect(new Date(lastH41ReleaseMs(afterEst)).toISOString()).toBe("2026-01-15T21:45:00.000Z");

    // 2026-07-16 is Thursday in EDT (-04:00): 16:45 ET = 20:45 UTC
    const afterEdt = Date.parse("2026-07-16T21:00:00Z");
    expect(new Date(lastH41ReleaseMs(afterEdt)).toISOString()).toBe("2026-07-16T20:45:00.000Z");
  });
});

describe("FRED board HTTP routes, persistence, and webhook filtering", () => {
  let db: Db;
  let app: FastifyInstance;
  const headers = { "x-api-key": "test-fred-api-key" };

  beforeAll(async () => {
    process.env.MACRO_API_KEY = "test-fred-api-key";
    process.env.MACRO_WEBHOOK_SECRET = "test-fred-webhook-secret";
    delete process.env.FRED_API_KEY;
    delete process.env.DATABASE_URL;
    db = await openDatabase({ memory: true });
    app = buildServer(db);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  it("returns 404 before snapshots exist and 503 on admin poll when FRED_API_KEY is unset", async () => {
    expect((await app.inject({ method: "GET", url: "/housing", headers })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/liquidity", headers })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/vix", headers })).statusCode).toBe(404);

    const noAuth = await app.inject({ method: "GET", url: "/housing" });
    expect(noAuth.statusCode).toBe(401);

    const pollNoKey = await app.inject({ method: "POST", url: "/admin/poll/housing", headers });
    expect(pollNoKey.statusCode).toBe(503);
    expect(pollNoKey.json().error).toBe("fred_key_missing");
  });

  it("stores and serves /housing, /liquidity, /vix (+ ?since=), and surfaces freshness in /health", async () => {
    const fixedNow = Date.parse("2026-01-20T15:00:00Z");
    const mockFetch = makeFredMock({
      // Housing (7 series)
      MORTGAGE30US: [
        { date: "2025-01-16", value: "7.04" },
        { date: "2026-01-15", value: "6.22" },
      ],
      HOUST1F: [{ date: "2025-12-01", value: "1050" }],
      HOUST5F: [{ date: "2025-12-01", value: "380" }],
      MSACSR: [{ date: "2025-12-01", value: "8.2" }],
      HSN1F: [{ date: "2025-12-01", value: "698" }],
      MSPUS: [{ date: "2025-10-01", value: "420400" }],
      BAMLC0A4CBBB: [{ date: "2026-01-16", value: "1.12" }],
      // Liquidity (10 series; WALCL/TREAST/FEDDT/WSHOMCB/WTREGEN/WRESBAL in $M)
      WALCL: [
        { date: "2025-12-31", value: "6850000" },
        { date: "2026-01-14", value: "6825000" },
      ],
      TREAST: [
        { date: "2025-12-31", value: "4300000" },
        { date: "2026-01-14", value: "4290000" },
      ],
      FEDDT: [{ date: "2026-01-14", value: "2347" }],
      WSHOMCB: [{ date: "2026-01-14", value: "2210000" }],
      WTREGEN: [
        { date: "2025-12-31", value: "720000" },
        { date: "2026-01-14", value: "750000" },
      ],
      RRPONTSYD: [
        { date: "2025-12-31", value: "90" },
        { date: "2026-01-14", value: "40" },
      ],
      GDP: [{ date: "2025-10-01", value: "30000" }],
      WRESBAL: [{ date: "2026-01-14", value: "3250000" }],
      SOFR: [{ date: "2026-01-16", value: "4.33" }],
      IORB: [{ date: "2026-01-01", value: "4.40" }],
      // VIX
      VIXCLS: [
        { date: "2019-01-02", value: "23.22" },
        { date: "2025-06-02", value: "17.50" },
        { date: "2026-01-16", value: "15.80" },
      ],
    });

    const h1 = await pollHousingBoard(db, { fredApiKey: "k" }, { fetchImpl: mockFetch, nowMs: fixedNow, emitEvents: false });
    expect(h1.created).toBe(true);
    expect(h1.changed).toBe(true);
    const h2 = await pollHousingBoard(db, { fredApiKey: "k" }, { fetchImpl: mockFetch, nowMs: fixedNow + 60_000, emitEvents: false });
    expect(h2.created).toBe(false);
    expect(h2.changed).toBe(false);
    expect(h2.snapshot.data_ts).toBe(fixedNow);

    await pollLiquidityBoard(db, { fredApiKey: "k" }, { fetchImpl: mockFetch, nowMs: fixedNow, emitEvents: false });
    await pollVixBoard(db, { fredApiKey: "k" }, { fetchImpl: mockFetch, nowMs: fixedNow, emitEvents: false });

    const housingRes = await app.inject({ method: "GET", url: "/housing", headers });
    expect(housingRes.statusCode).toBe(200);
    const housingBody = housingRes.json();
    expect(housingBody.board).toBe("housing");
    expect(Object.keys(housingBody.series)).toHaveLength(7);
    expect(housingBody.series.rate30.last).toEqual({ d: "2026-01-15", v: 6.22 });
    expect(housingBody.series.spread.last).toEqual({ d: "2026-01-16", v: 112 });
    expect(housingBody.series.price.last).toEqual({ d: "2025-10-01", v: 420.4 });

    const liqRes = await app.inject({ method: "GET", url: "/liquidity", headers });
    expect(liqRes.statusCode).toBe(200);
    const liqBody = liqRes.json();
    expect(liqBody.board).toBe("liquidity");
    expect(liqBody.levels.assets.v).toBe(6825);
    expect(liqBody.levels.tga.v).toBe(750);
    expect(liqBody.derived.last).toEqual({ d: "2026-01-14", v: 6035, pctGdp: 20.12 });

    const vixAll = await app.inject({ method: "GET", url: "/vix", headers });
    expect(vixAll.statusCode).toBe(200);
    expect(vixAll.json().n).toBe(3);

    const vixSince = await app.inject({ method: "GET", url: "/vix?since=2025-01-01", headers });
    expect(vixSince.statusCode).toBe(200);
    expect(vixSince.json().n).toBe(2);
    expect(vixSince.json().obs[0][0]).toBe("2025-06-02");

    const vixBad = await app.inject({ method: "GET", url: "/vix?since=not-a-date", headers });
    expect(vixBad.statusCode).toBe(400);

    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json().fred_boards.housing.available).toBe(true);
    expect(health.json().fred_boards.liquidity.available).toBe(true);
    expect(health.json().fred_boards.vix.available).toBe(true);
  });

  it("delivers fred_board events to JSON webhooks by default without spamming Discord hooks", async () => {
    const ev: FeedEvent = {
      type: "fred_board",
      board: "liquidity",
      data_ts: 1768921200000,
      as_of: "2026-01-20T15:00:00.000Z",
      created: false,
      at: "2026-01-20T15:00:00.000Z",
      headline: "Fed H.4.1 Liquidity: net $6035B (2026-01-14)",
      source: "fred",
    };

    expect(matchesWebhookFilter(ev, {}, "json")).toBe(true);
    expect(matchesWebhookFilter(ev, {}, "discord")).toBe(false);
    expect(matchesWebhookFilter(ev, {}, "slack")).toBe(false);
    expect(matchesWebhookFilter(ev, {}, "telegram")).toBe(false);
    expect(matchesWebhookFilter(ev, { event_types: ["fred_board"] }, "discord")).toBe(true);
    expect(matchesWebhookFilter(ev, { releases: ["liquidity"] }, "json")).toBe(true);
    expect(matchesWebhookFilter(ev, { releases: ["housing"] }, "json")).toBe(false);

    await addWebhook(db, "wh-json-1", "https://terminal.example.com/macro", { format: "json", filters: {} });
    await addWebhook(db, "wh-discord-1", "https://discord.example.com/hook", { format: "discord", filters: {} });

    const deliveredUrls: string[] = [];
    await deliverWebhooks(db, "test-fred-webhook-secret", ev, {
      skipPublicCheck: true,
      fetchImpl: (async (url: string | URL | Request) => {
        deliveredUrls.push(String(url));
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
    });

    expect(deliveredUrls).toEqual(["https://terminal.example.com/macro"]);
    const rows = await listWebhookDeliveries(db, { limit: 10 });
    expect(rows.some((r) => r.event_type === "fred_board" && r.event_key === "fred:liquidity:1768921200000")).toBe(true);
  });

  it("renders FRED board panels in /status and /dashboard with valid inline JS", async () => {
    const statusRes = await app.inject({ method: "GET", url: "/status" });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.body).toContain('id="fred-boards-body"');
    expect(statusRes.body).toContain("renderFredBoards");
    const statusScript = statusRes.body.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
    expect(statusScript.length).toBeGreaterThan(100);
    expect(() => new Function(statusScript)).not.toThrow();

    const dashRes = await app.inject({ method: "GET", url: "/dashboard" });
    expect(dashRes.statusCode).toBe(200);
    expect(dashRes.body).toContain('id="liquidity-box"');
    expect(dashRes.body).toContain('id="housing-box"');
    expect(dashRes.body).toContain('id="vix-box"');
    const dashScript = dashRes.body.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
    expect(dashScript.length).toBeGreaterThan(100);
    expect(() => new Function(dashScript)).not.toThrow();
  });
});

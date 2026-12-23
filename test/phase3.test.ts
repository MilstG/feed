import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import type { FastifyInstance } from "fastify";
import { openDatabase, type Db } from "../src/db.js";
import { ZONE, isPrintRelease } from "../src/domain.js";
import { formatWebhookPayload, matchesWebhookFilter } from "../src/formatters.js";
import { clearHttpCache, fetchTextConditional, httpCacheSize } from "../src/http-cache.js";
import { renderCalendarIcs } from "../src/ical.js";
import { blendNowcastPoints, parseNyFedGdpNowcast } from "../src/nowcast.js";
import { evaluateOpsAlerts } from "../src/ops-alerts.js";
import { buildServer, deliverWebhooks, processDueWebhookRetries } from "../src/server.js";
import {
  addWebhook,
  applyConsensus,
  listFeedEventsSince,
  listOpsAlerts,
  listWebhookDeliveries,
  publishLatest,
  recordFeedEvent,
  seedIfEmpty,
  upsertCalendar,
  upsertMarketRates,
  upsertTreasuryAuctions,
} from "../src/store.js";
import { parseTreasuryAuctions, parseTreasuryYieldCurveXml } from "../src/treasury.js";

describe("Point #2: Coverage expansion (Treasury auctions, market rates, NY Fed Nowcast, new releases)", () => {
  it("registers the 6 new US macro print releases in RELEASES", () => {
    for (const id of [
      "umich",
      "durable_goods",
      "housing_starts",
      "industrial_production",
      "empire_state",
      "philly_fed",
    ]) {
      expect(isPrintRelease(id)).toBe(true);
    }
  });

  it("parses US Treasury Fiscal Data auctions JSON for 2Y/5Y/10Y/30Y Notes and Bonds", () => {
    const payload = {
      data: [
        {
          cusip: "91282CLW9",
          issue_date: "2026-12-15",
          record_date: "2026-12-10",
          security_type: "Note",
          security_term: "10-Year",
          high_yield: "4.235",
          bid_to_cover_ratio: "2.58",
          offering_amt: "39000000000",
          total_accepted: "39000010000",
          comp_accepted: "38500000000",
          indirect_bidder_accepted: "27335000000",
          direct_bidder_accepted: "6930000000",
          primary_dealer_accepted: "4235000000",
        },
        {
          cusip: "912797XX1",
          issue_date: "2026-12-15",
          security_type: "Bill",
          security_term: "13-Week",
          high_yield: "4.10",
        },
      ],
    };
    const auctions = parseTreasuryAuctions(payload);
    expect(auctions).toHaveLength(1);
    expect(auctions[0]).toMatchObject({
      cusip: "91282CLW9",
      security_term: "10-Year",
      high_yield: 4.235,
      bid_to_cover: 2.58,
      indirect_pct: 71,
      direct_pct: 18,
      primary_dealer_pct: 11,
    });
    expect(auctions[0].headline).toContain("10-Year Note Auction");
  });

  it("parses US Treasury daily yield curve XML and computes 2s10s spread", () => {
    const xml = `<feed><entry><content><m:properties>
      <d:NEW_DATE>2026-12-17T00:00:00</d:NEW_DATE>
      <d:BC_2YEAR>4.15</d:BC_2YEAR>
      <d:BC_5YEAR>4.22</d:BC_5YEAR>
      <d:BC_10YEAR>4.42</d:BC_10YEAR>
      <d:BC_30YEAR>4.61</d:BC_30YEAR>
    </m:properties></content></entry></feed>`;
    const rates = parseTreasuryYieldCurveXml(xml);
    expect(rates).toEqual([
      { obs_date: "2026-12-17", series: "ust_2y", value: 4.15, source: "treasury" },
      { obs_date: "2026-12-17", series: "ust_5y", value: 4.22, source: "treasury" },
      { obs_date: "2026-12-17", series: "ust_10y", value: 4.42, source: "treasury" },
      { obs_date: "2026-12-17", series: "ust_30y", value: 4.61, source: "treasury" },
      { obs_date: "2026-12-17", series: "spread_2s10s", value: 0.27, source: "treasury" },
    ]);
  });

  it("parses NY Fed Staff Nowcast and blends multi-model GDP nowcasts", () => {
    const html = `<p>The New York Fed Staff Nowcast for 2026:Q4 stands at 2.2% as of December 18.</p>`;
    const ny = parseNyFedGdpNowcast(html);
    expect(ny).toEqual([{ release: "gdp", period: "2026-Q4", metric: "real_qq_saar", consensus: 2.2 }]);

    const blended = blendNowcastPoints([
      { release: "gdp", period: "2026-Q4", metric: "real_qq_saar", consensus: 3.0 },
      ...ny,
    ]);
    expect(blended).toEqual([{ release: "gdp", period: "2026-Q4", metric: "real_qq_saar", consensus: 2.6 }]);
  });
});

describe("Point #3: Webhook filters, Discord/Slack/Telegram formatters, and iCal", () => {
  const samplePrintEvent = {
    type: "print" as const,
    release: "cpi",
    period: "2026-12",
    created: true,
    at: "2026-12-18T13:30:01.000Z",
    headline: "CPI 2026-12: headline_mm 0.4% (est 0.2%, +0.2%)",
    source: "bls-news",
    lag_ms: 1120,
    print: {
      release: "cpi",
      name: "CPI",
      agency: "BLS",
      period: "2026-12",
      headline: "CPI 2026-12: headline_mm 0.4% (est 0.2%, +0.2%)",
      released_at: "2026-12-18T13:30:00.000Z",
      captured_at: "2026-12-18T13:30:01.000Z",
      scheduled_at: "2026-12-18T13:30:00.000Z",
      lag_ms: 1120,
      source: "bls-news",
      source_url: "https://www.bls.gov/news.release/cpi.nr0.htm",
      estimate: null,
      detail: {},
      metrics: {
        headline_mm: {
          actual: 0.4,
          consensus: 0.2,
          prior: 0.3,
          revised_prior: null,
          surprise: 0.2,
          revision: null,
          unit: "pct",
        },
      },
    },
  };

  it("evaluates webhook release, event_type, and min_surprise_abs filters accurately", () => {
    expect(matchesWebhookFilter(samplePrintEvent, { releases: ["cpi", "jobs"] })).toBe(true);
    expect(matchesWebhookFilter(samplePrintEvent, { releases: ["jobs"] })).toBe(false);
    expect(matchesWebhookFilter(samplePrintEvent, { event_types: ["fomc"] })).toBe(false);
    expect(matchesWebhookFilter(samplePrintEvent, { min_surprise_abs: 0.15 })).toBe(true);
    expect(matchesWebhookFilter(samplePrintEvent, { min_surprise_abs: 0.5 })).toBe(false);
  });

  it("formats Discord, Slack, and Telegram payloads cleanly", () => {
    const discord = JSON.parse(formatWebhookPayload(samplePrintEvent, "discord"));
    expect(discord.embeds).toHaveLength(1);
    expect(discord.embeds[0].title).toContain("CPI 2026-12");

    const slack = JSON.parse(formatWebhookPayload(samplePrintEvent, "slack"));
    expect(slack.blocks[0].type).toBe("header");
    expect(slack.text).toContain("CPI 2026-12");

    const telegram = JSON.parse(formatWebhookPayload(samplePrintEvent, "telegram", { chat_id: "-10012345" }));
    expect(telegram.chat_id).toBe("-10012345");
    expect(telegram.parse_mode).toBe("HTML");
    expect(telegram.text).toContain("<b>CPI 2026-12");
  });

  it("renders valid RFC 5545 iCalendar (.ics) with embedded consensus estimates", () => {
    const ics = renderCalendarIcs(
      [
        {
          release: "cpi",
          name: "CPI",
          period: "2026-12",
          date: "2027-01-13",
          time: "08:30",
          timezone: "America/New_York",
          scheduled_at: "2027-01-13T13:30:00.000Z",
          agency: "BLS",
          estimate: null,
          source_url: "https://www.bls.gov/",
        },
      ],
      new Map([["cpi:2026-12", { headline_mm: { value: 0.25, source: "nowcast" } }]]),
    );
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("SUMMARY:CPI (2026-12)");
    expect(ics).toContain("headline_mm: 0.25 (nowcast)");
    expect(ics).toContain("END:VCALENDAR");
  });
});

describe("Point #4: Conditional HTTP cache (ETag / 304)", () => {
  it("stores ETag and sends If-None-Match on subsequent requests, handling 304 Not Modified", async () => {
    clearHttpCache();
    let seenIfNoneMatch: string | null = null;
    const mockFetch = (async (_url: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seenIfNoneMatch = headers.get("if-none-match");
      if (seenIfNoneMatch === '"v1"') {
        return new Response(null, { status: 304 });
      }
      return new Response("<html>CPI Release</html>", {
        status: 200,
        headers: { etag: '"v1"' },
      });
    }) as typeof fetch;

    const url = "https://www.bls.gov/news.release/cpi.nr0.htm";
    const first = await fetchTextConditional(url, { "user-agent": "test" }, 5_000, mockFetch);
    expect(first.notModified).toBe(false);
    expect(first.text).toContain("CPI Release");
    expect(httpCacheSize()).toBe(1);

    const second = await fetchTextConditional(url, { "user-agent": "test" }, 5_000, mockFetch);
    expect(seenIfNoneMatch).toBe('"v1"');
    expect(second.notModified).toBe(true);
    expect(second.text).toBeNull();
  });
});

describe("Phase 3 End-to-End: API routes, SSE replay, durable retries, scoped keys, and ops alerts", () => {
  let db: Db;
  let app: FastifyInstance;

  beforeAll(async () => {
    process.env.MACRO_API_KEY = "read-key";
    process.env.MACRO_ADMIN_API_KEY = "admin-key";
    process.env.MACRO_WEBHOOK_SECRET = "test-webhook-secret";
    delete process.env.DATABASE_URL;
    db = await openDatabase({ memory: true });
    await seedIfEmpty(db);
    app = buildServer(db);
  });

  afterAll(async () => {
    delete process.env.MACRO_ADMIN_API_KEY;
    await app.close();
    await db.close();
  });

  it("enforces scoped read vs admin API keys when MACRO_ADMIN_API_KEY is set", async () => {
    // Read key can read data routes
    const readOk = await app.inject({ method: "GET", url: "/prints/latest", headers: { "x-api-key": "read-key" } });
    expect(readOk.statusCode).toBe(200);

    // Read key is blocked from /admin/* and POST /webhooks with 403
    const readBlocked = await app.inject({
      method: "POST",
      url: "/admin/consensus",
      headers: { "x-api-key": "read-key" },
      payload: { release: "cpi", period: "2027-04", metrics: { headline_mm: 0.2 } },
    });
    expect(readBlocked.statusCode).toBe(403);
    expect(readBlocked.json().error).toBe("admin_required");

    // Admin key succeeds on /admin/*
    const adminOk = await app.inject({
      method: "POST",
      url: "/admin/consensus",
      headers: { "x-api-key": "admin-key" },
      payload: { release: "cpi", period: "2027-04", metrics: { headline_mm: 0.2 } },
    });
    expect(adminOk.statusCode).toBe(200);
  });

  it("serves /treasury/auctions, /rates/latest, /rates/:series, /calendar.ics, and /briefing/week", async () => {
    await upsertTreasuryAuctions(db, [
      {
        cusip: "91282TEST1",
        issue_date: "2026-12-16",
        record_date: "2026-12-11",
        security_type: "Note",
        security_term: "10-Year",
        high_yield: 4.25,
        bid_to_cover: 2.55,
        indirect_pct: 70.2,
        direct_pct: 18.1,
        primary_dealer_pct: 11.7,
        offering_amount: 39_000_000_000,
        accepted_amount: 39_000_000_000,
        source_url: "https://api.fiscaldata.treasury.gov/",
      },
    ]);
    await upsertMarketRates(db, [
      { obs_date: "2026-12-17", series: "ust_10y", value: 4.42, source: "treasury" },
      { obs_date: "2026-12-17", series: "ust_2y", value: 4.15, source: "treasury" },
      { obs_date: "2026-12-17", series: "spread_2s10s", value: 0.27, source: "treasury" },
    ]);

    const headers = { "x-api-key": "read-key" };

    const aucRes = await app.inject({ method: "GET", url: "/treasury/auctions?term=10-Year", headers });
    expect(aucRes.statusCode).toBe(200);
    expect(aucRes.json().auctions).toHaveLength(1);
    expect(aucRes.json().auctions[0].high_yield).toBe(4.25);

    const ratesRes = await app.inject({ method: "GET", url: "/rates/latest", headers });
    expect(ratesRes.statusCode).toBe(200);
    expect(ratesRes.json().rates.length).toBeGreaterThanOrEqual(3);

    const seriesRes = await app.inject({ method: "GET", url: "/rates/ust_10y", headers });
    expect(seriesRes.statusCode).toBe(200);
    expect(seriesRes.json().observations[0].value).toBe(4.42);

    const icsRes = await app.inject({ method: "GET", url: "/calendar.ics?from=2026-12-01&to=2026-12-31", headers });
    expect(icsRes.statusCode).toBe(200);
    expect(icsRes.headers["content-type"]).toContain("text/calendar");
    expect(icsRes.body).toContain("BEGIN:VCALENDAR");

    const briefRes = await app.inject({ method: "GET", url: "/briefing/week", headers });
    expect(briefRes.statusCode).toBe(200);
    const brief = briefRes.json();
    expect(brief.scope).toBe("week");
    expect(brief.recent_auctions).toHaveLength(1);
    expect(brief.rates_snapshot.length).toBeGreaterThanOrEqual(3);
  });

  it("persists SSE events with monotonic seq IDs for Last-Event-ID replay", async () => {
    const e1 = await recordFeedEvent(db, {
      type: "print",
      release: "cpi",
      period: "2027-01",
      created: true,
      at: "2027-01-13T13:30:01.000Z",
    });
    const e2 = await recordFeedEvent(db, {
      type: "fomc",
      meeting_date: "2027-01-27",
      created: true,
      at: "2027-01-27T19:00:01.000Z",
    });
    expect(e2.seq!).toBeGreaterThan(e1.seq!);
    const replayed = await listFeedEventsSince(db, e1.seq!, 10);
    expect(replayed).toHaveLength(1);
    expect(replayed[0].type).toBe("fomc");
    expect(replayed[0].id).toBe(String(e2.seq));
  });

  it("delivers filtered webhooks durably via Postgres next_retry_at queue", async () => {
    await addWebhook(db, "hook-discord-cpi", "https://example.com/discord-cpi", {
      format: "discord",
      filters: { releases: ["cpi"] },
    });

    // Non-matching release (jobs) should NOT enqueue any delivery
    await deliverWebhooks(
      db,
      "test-webhook-secret",
      { type: "print", release: "jobs", period: "2027-05", created: true, at: new Date().toISOString() },
      { durable: true, skipPublicCheck: true, fetchImpl: (async () => new Response("ok", { status: 200 })) as typeof fetch },
    );
    expect(await listWebhookDeliveries(db, { limit: 10 })).toHaveLength(0);

    // Matching CPI event fails first attempt (503) -> stored pending with next_retry_at
    let attempts = 0;
    const flakyFetch = (async (_url: unknown, init?: RequestInit) => {
      attempts += 1;
      const body = JSON.parse(String(init?.body ?? "{}"));
      expect(Array.isArray(body.embeds)).toBe(true); // Discord format verified
      return new Response(attempts === 1 ? "busy" : "ok", { status: attempts === 1 ? 503 : 200 });
    }) as typeof fetch;

    await deliverWebhooks(
      db,
      "test-webhook-secret",
      { type: "print", release: "cpi", period: "2027-05", created: true, at: new Date().toISOString(), headline: "CPI 2027-05" },
      { durable: true, retryDelaysMs: [0, 1000], skipPublicCheck: true, fetchImpl: flakyFetch },
    );

    const pending = await listWebhookDeliveries(db, { status: "pending" });
    expect(pending).toHaveLength(1);
    expect(pending[0].attempts).toBe(1);
    expect(pending[0].next_retry_at).not.toBeNull();

    // Durable retry worker drains the due delivery and marks it delivered
    const drained = await processDueWebhookRetries(db, "test-webhook-secret", {
      skipPublicCheck: true,
      fetchImpl: flakyFetch,
      retryDelaysMs: [0, 1000],
    });
    expect(drained).toBe(1);

    const delivered = await listWebhookDeliveries(db, { status: "delivered" });
    expect(delivered).toHaveLength(1);
    expect(delivered[0].attempts).toBe(2);
    expect(delivered[0].next_retry_at).toBeNull();
  });

  it("fires and auto-resolves dead-man's switch ops alerts for late releases and missing Tier-1 consensus", async () => {
    await upsertCalendar(db, [
      {
        release: "cpi",
        period: "2027-06",
        date: "2027-07-14",
        time: "08:30",
        agency: "BLS",
        estimate: null,
        sourceUrl: "test",
      },
    ]);

    const firedBodies: string[] = [];
    const mockOpsFetch = (async (_url: unknown, init?: RequestInit) => {
      firedBodies.push(String(init?.body ?? ""));
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    // 1. At T-15m (08:15 ET) with no consensus -> missing_consensus alert fires
    const tMinus15 = DateTime.fromISO("2027-07-14T08:15:00", { zone: ZONE });
    const res1 = await evaluateOpsAlerts(db, { opsWebhookUrl: "https://example.com/ops" }, { now: tMinus15, fetchImpl: mockOpsFetch });
    expect(res1.fired.some((a) => a.alert_key === "missing_consensus:cpi:2027-06")).toBe(true);
    expect(firedBodies).toHaveLength(1);

    // Populate consensus -> resolves missing_consensus
    await applyConsensus(db, [{ release: "cpi", period: "2027-06", metric: "headline_mm", consensus: 0.2 }], "nowcast");
    const res1b = await evaluateOpsAlerts(db, { opsWebhookUrl: "" }, { now: tMinus15 });
    expect(res1b.resolved).toContain("missing_consensus:cpi:2027-06");

    // 2. At T+10m (08:40 ET) still not captured -> critical late_release alert fires
    const tPlus10 = DateTime.fromISO("2027-07-14T08:40:00", { zone: ZONE });
    const res2 = await evaluateOpsAlerts(db, { opsWebhookUrl: "https://example.com/ops" }, { now: tPlus10, fetchImpl: mockOpsFetch });
    expect(res2.fired.some((a) => a.alert_key === "late_release:cpi:2027-06" && a.severity === "critical")).toBe(true);

    // Check /ops/alerts?active=true returns it
    const alertRes = await app.inject({ method: "GET", url: "/ops/alerts?active=true", headers: { "x-api-key": "read-key" } });
    expect(alertRes.statusCode).toBe(200);
    expect(alertRes.json().alerts.some((a: { alert_key: string }) => a.alert_key === "late_release:cpi:2027-06")).toBe(true);

    // Capture the print -> late_release alert auto-resolves
    await publishLatest(db, "cpi", [{ period: "2027-06", values: { headline_mm: 0.3 } }], "bls-news");
    const res3 = await evaluateOpsAlerts(db, { opsWebhookUrl: "" }, { now: tPlus10 });
    expect(res3.resolved).toContain("late_release:cpi:2027-06");
    expect((await listOpsAlerts(db, { activeOnly: true })).some((a) => a.alert_key === "late_release:cpi:2027-06")).toBe(false);
  });

  it("auto-resolves missing_consensus once release time passes and late_release after its 6h window", async () => {
    await upsertCalendar(db, [
      {
        release: "gdp",
        period: "2027-Q2",
        date: "2027-09-23",
        time: "08:30",
        agency: "BEA",
        estimate: "third",
        sourceUrl: "test",
      },
    ]);

    // Fires at T-1m when no consensus is cached
    const tMinus1 = DateTime.fromISO("2027-09-23T08:29:00", { zone: ZONE });
    const fired = await evaluateOpsAlerts(db, { opsWebhookUrl: "" }, { now: tMinus1 });
    expect(fired.fired.some((a) => a.alert_key === "missing_consensus:gdp:2027-Q2")).toBe(true);

    // At T+1m (release time passed) -> missing_consensus auto-resolves even without consensus arriving
    const tPlus1 = DateTime.fromISO("2027-09-23T08:31:00", { zone: ZONE });
    const afterRelease = await evaluateOpsAlerts(db, { opsWebhookUrl: "" }, { now: tPlus1 });
    expect(afterRelease.resolved).toContain("missing_consensus:gdp:2027-Q2");
    expect((await listOpsAlerts(db, { activeOnly: true })).some((a) => a.alert_key === "missing_consensus:gdp:2027-Q2")).toBe(false);

    // Fires late_release at T+10m, then auto-resolves once past the T+6h window
    const tPlus10 = DateTime.fromISO("2027-09-23T08:40:00", { zone: ZONE });
    const lateFired = await evaluateOpsAlerts(db, { opsWebhookUrl: "" }, { now: tPlus10 });
    expect(lateFired.fired.some((a) => a.alert_key === "late_release:gdp:2027-Q2")).toBe(true);

    const tPlus7h = DateTime.fromISO("2027-09-23T15:30:00", { zone: ZONE });
    const lateExpired = await evaluateOpsAlerts(db, { opsWebhookUrl: "" }, { now: tPlus7h });
    expect(lateExpired.resolved).toContain("late_release:gdp:2027-Q2");
    expect((await listOpsAlerts(db, { activeOnly: true })).some((a) => a.alert_key === "late_release:gdp:2027-Q2")).toBe(false);
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../src/db.js";
import { parseBlsNewsRelease, parseFedMonetaryRss } from "../src/fast-parsers.js";
import { computeSepDeltas, diffFomcStatements, extractFomcStatementText } from "../src/fomc-diff.js";
import { nextPollDelayMs } from "../src/scheduler.js";
import { buildServer } from "../src/server.js";
import { applyConsensus, getFomc, publishLatest, recentLatencyStats, seedIfEmpty, upsertFomc } from "../src/store.js";
import type { FastifyInstance } from "fastify";

describe("adaptive sniper scheduler", () => {
  const cfg = { burstIntervalMs: 1_000, pollWindowMinutes: 30 };

  it("bursts from T-2s to T+60s, steps down, and keeps recovery polling for 6 hours", () => {
    expect(nextPollDelayMs(-3_000, cfg)).toBeNull();
    expect(nextPollDelayMs(-2_000, cfg)).toBe(1_000);
    expect(nextPollDelayMs(0, cfg)).toBe(1_000);
    expect(nextPollDelayMs(59_999, cfg)).toBe(1_000);
    expect(nextPollDelayMs(60_000, cfg)).toBe(3_000);
    expect(nextPollDelayMs(5 * 60_000, cfg)).toBe(15_000);
    expect(nextPollDelayMs(30 * 60_000, cfg)).toBe(120_000);
    expect(nextPollDelayMs(5 * 60 * 60_000, cfg)).toBe(120_000);
    expect(nextPollDelayMs(6 * 60 * 60_000, cfg)).toBeNull();
  });
});

describe("fast-path BLS news release parsers", () => {
  it("parses CPI news release HTML", () => {
    const html = `<html><body>
      <h1>Consumer Price Index – November 2026</h1>
      <p>The Consumer Price Index for All Urban Consumers (CPI-U) increased 0.3 percent on a seasonally adjusted basis, after rising 0.2 percent in October. Over the last 12 months, the all items index increased 2.7 percent before seasonal adjustment.</p>
      <p>The index for all items less food and energy rose 0.3 percent in November. The all items less food and energy index rose 3.3 percent over the last 12 months.</p>
    </body></html>`;
    expect(parseBlsNewsRelease("cpi", html)).toEqual({
      period: "2026-11",
      values: { headline_mm: 0.3, headline_yy: 2.7, core_mm: 0.3, core_yy: 3.3 },
    });
  });

  it("parses Employment Situation (jobs) news release HTML", () => {
    const html = `<html><body>
      <h1>The Employment Situation – November 2026</h1>
      <p>Total nonfarm payroll employment increased by 227,000 in November, and the unemployment rate changed little at 4.2 percent.</p>
      <p>In November, average hourly earnings for all employees on private nonfarm payrolls rose by $0.13, or 0.4 percent, to $35.61. Over the past 12 months, average hourly earnings have increased by 4.0 percent.</p>
    </body></html>`;
    expect(parseBlsNewsRelease("jobs", html)).toEqual({
      period: "2026-11",
      values: { nfp: 227, unemployment: 4.2, ahe_mm: 0.4, ahe_yy: 4.0 },
    });
  });

  it("parses PPI, JOLTS, and ECI news release HTML", () => {
    const ppiHtml = `<h1>Producer Price Indexes – November 2026</h1>
      <p>The Producer Price Index for final demand declined 0.1 percent in November, seasonally adjusted. On an unadjusted basis, the index for final demand increased 3.0 percent for the 12 months ended in November. The index for final demand less foods and energy rose 0.2 percent in November.</p>`;
    expect(parseBlsNewsRelease("ppi", ppiHtml)).toEqual({
      period: "2026-11",
      values: { final_demand_mm: -0.1, final_demand_yy: 3.0, core_mm: 0.2 },
    });

    const joltsHtml = `<h1>Job Openings and Labor Turnover – October 2026</h1>
      <p>The number of job openings changed little at 7.7 million. The number of hires was little changed at 5.3 million. The number of quits increased to 3.3 million.</p>`;
    expect(parseBlsNewsRelease("jolts", joltsHtml)).toEqual({
      period: "2026-10",
      values: { openings: 7700, hires: 5300, quits: 3300 },
    });

    const eciHtml = `<h1>Employment Cost Index – September 2026</h1>
      <p>Compensation costs for civilian workers increased 0.8 percent, seasonally adjusted. Wages and salaries increased 0.8 percent. For the 12-month period ending in September 2026, compensation costs for civilian workers increased 3.9 percent.</p>`;
    expect(parseBlsNewsRelease("eci", eciHtml)).toEqual({
      period: "2026-Q3",
      values: { total_comp_qq: 0.8, wages_qq: 0.8, total_comp_yy: 3.9 },
    });
  });

  it("returns null on unrelated or empty HTML", () => {
    expect(parseBlsNewsRelease("cpi", "<html><body>Service Unavailable</body></html>")).toBeNull();
  });
});

describe("Fed monetary RSS & FOMC diffing", () => {
  it("extracts FOMC statement URLs from Fed RSS and skips minutes", () => {
    const xml = `<rss><channel>
      <item>
        <title>Federal Reserve issues FOMC statement</title>
        <link>https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm</link>
      </item>
      <item>
        <title>Minutes of the Federal Open Market Committee</title>
        <link>https://www.federalreserve.gov/newsevents/pressreleases/monetary20261230a.htm</link>
      </item>
    </channel></rss>`;
    const items = parseFedMonetaryRss(xml);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      date: "2026-12-09",
      url: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm",
    });
  });

  it("computes sentence-level FOMC statement diffs and SEP median deltas", () => {
    const priorHtml = `<div id="article"><p>Recent indicators suggest that economic activity has continued to expand at a solid pace. Inflation has made progress toward the Committee's 2 percent objective.</p></div>`;
    const currHtml = `<div id="article"><p>Recent indicators suggest that economic activity has continued to expand at a solid pace. Inflation remains somewhat elevated.</p></div>`;
    const diff = diffFomcStatements("2026-11-05", extractFomcStatementText(priorHtml), extractFomcStatementText(currHtml));
    expect(diff.prior_meeting_date).toBe("2026-11-05");
    expect(diff.unchanged_count).toBe(1);
    expect(diff.added_sentences).toEqual(["Inflation remains somewhat elevated."]);
    expect(diff.removed_sentences).toEqual(["Inflation has made progress toward the Committee's 2 percent objective."]);

    const deltas = computeSepDeltas(
      "2026-09-16",
      { years: ["2026", "2027"], medians: { gdp: { "2026": 2.5, "2027": 2.0, longer_run: 1.8 }, federal_funds: { "2026": 3.9, "2027": 3.4, longer_run: 3.0 } } },
      { years: ["2026", "2027"], medians: { gdp: { "2026": 2.9, "2027": 2.1, longer_run: 2.2 }, federal_funds: { "2026": 4.1, "2027": 3.4, longer_run: 3.4 } } },
    );
    expect(deltas?.deltas.gdp).toEqual({ "2026": 0.4, "2027": 0.1, longer_run: 0.4 });
    expect(deltas?.deltas.federal_funds).toEqual({ "2026": 0.2, "2027": 0, longer_run: 0.4 });
  });
});

describe("pre-release consensus, surprises, FOMC auto-diff, and telemetry", () => {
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

  it("hydrates pre-fetched consensus immediately on publishLatest and computes surprise, revision, headline, and lag_ms", async () => {
    const headers = { "x-api-key": "test-key" };

    // Pre-register upcoming consensus via /admin/consensus BEFORE print exists
    const pre = await app.inject({
      method: "POST",
      url: "/admin/consensus",
      headers,
      payload: { release: "cpi", period: "2027-01", metrics: { headline_mm: 0.2 } },
    });
    expect(pre.statusCode).toBe(200);
    expect(pre.json().stored_for_upcoming).toBe(true);

    // Also cache consensus via applyConsensus (background provider)
    await applyConsensus(db, [{ release: "cpi", period: "2027-01", metric: "core_mm", consensus: 0.3 }]);

    const scheduledAt = "2027-02-12T13:30:00.000Z";
    const capturedAt = "2027-02-12T13:30:01.250Z";
    const result = await publishLatest(
      db,
      "cpi",
      [
        { period: "2026-12", values: { headline_mm: 0.3, core_mm: 0.3 } },
        { period: "2027-01", values: { headline_mm: 0.4, core_mm: 0.2 } },
      ],
      "bls-news",
      { scheduledAt, capturedAt },
    );

    expect(result.created).toBe(true);
    expect(result.print?.lag_ms).toBe(1250);
    expect(result.print?.metrics.headline_mm.consensus).toBe(0.2);
    expect(result.print?.metrics.headline_mm.surprise).toBe(0.2);
    expect(result.print?.metrics.core_mm.consensus).toBe(0.3);
    expect(result.print?.metrics.core_mm.surprise).toBe(-0.1);
    expect(result.print?.headline).toContain("CPI 2027-01:");

    const stats = await recentLatencyStats(db, 5);
    expect(stats.some((s) => s.release === "cpi" && s.period === "2027-01" && s.lag_ms === 1250)).toBe(true);

    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json().scheduler).toBeDefined();
    expect(Array.isArray(health.json().latency)).toBe(true);
  });

  it("auto-computes FOMC statement_diff and sep_deltas on upsertFomc", async () => {
    await upsertFomc(db, {
      meeting_date: "2026-12-09",
      target_low: 4,
      target_high: 4.25,
      change_bps: 25,
      vote_for: 12,
      vote_against: 0,
      dissents: [],
      statement_url: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm",
      statement_text: "Economic activity has expanded at a solid pace. Inflation has moved closer to 2 percent.",
      sep: { years: ["2026", "2027"], medians: { federal_funds: { "2026": 4.1, "2027": 3.6, longer_run: 3.4 } } },
      released_at: "2026-12-09T19:00:00.000Z",
      source_url: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm",
    });

    const next = await upsertFomc(db, {
      meeting_date: "2027-01-27",
      target_low: 4,
      target_high: 4.25,
      change_bps: 0,
      vote_for: 12,
      vote_against: 0,
      dissents: [],
      statement_url: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20270127a.htm",
      statement_text: "Economic activity has expanded at a solid pace. Inflation remains somewhat elevated.",
      sep: { years: ["2026", "2027"], medians: { federal_funds: { "2026": 4.1, "2027": 3.9, longer_run: 3.4 } } },
      released_at: "2027-01-27T19:00:00.000Z",
      captured_at: "2027-01-27T19:00:01.400Z",
      lag_ms: 1400,
      source_url: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20270127a.htm",
    });

    expect(next.headline).toBe("FOMC 2027-01-27: holds to 4-4.25% (12-0) + SEP");
    expect(next.statement_diff?.prior_meeting_date).toBe("2026-12-09");
    expect(next.statement_diff?.added_sentences).toEqual(["Inflation remains somewhat elevated."]);
    expect(next.sep_deltas?.deltas.federal_funds["2027"]).toBe(0.3);

    const fetched = await getFomc(db, "2027-01-27");
    expect(fetched?.lag_ms).toBe(1400);
  });

  it("populates prior from DB even when a fast-path source returns only the single new period", async () => {
    const singleRow = await publishLatest(
      db,
      "cpi",
      [{ period: "2027-02", values: { headline_mm: 0.3, core_mm: 0.2 } }],
      "bls-news",
    );
    expect(singleRow.created).toBe(true);
    expect(singleRow.print?.metrics.headline_mm.prior).toBe(0.4);
    expect(singleRow.print?.metrics.core_mm.prior).toBe(0.2);
  });

  it("rejects unknown releases on POST /admin/poll/:release", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/poll/bogus",
      headers: { "x-api-key": "test-key" },
    });
    expect(res.statusCode).toBe(404);
  });
});

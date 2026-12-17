import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../src/db.js";
import { fomcMinutesReleaseDate, parseFedSpeechesRss, parseFomcMinutes } from "../src/fed-extra.js";
import { parseAtlantaFedGdpNow, parseClevelandFedNowcast } from "../src/nowcast.js";
import { buildServer, deliverWebhooks } from "../src/server.js";
import {
  addWebhook,
  applyConsensus,
  listWebhookDeliveries,
  publishLatest,
  seedIfEmpty,
  upsertFedSpeech,
  upsertFomcMinutes,
} from "../src/store.js";
import type { FastifyInstance } from "fastify";

describe("free public nowcast consensus parsers", () => {
  it("parses Cleveland Fed MoM and YoY inflation nowcast tables", () => {
    const html = `
      <h3>Month-over-Month Percent Change</h3>
      <table>
        <tr><th>Month</th><th>CPI</th><th>Core CPI</th><th>PCE</th><th>Core PCE</th></tr>
        <tr><td>December 2026</td><td>0.28</td><td>0.24</td><td>0.22</td><td>0.21</td></tr>
      </table>
      <h3>Year-over-Year Percent Change</h3>
      <table>
        <tr><th>Month</th><th>CPI</th><th>Core CPI</th><th>PCE</th><th>Core PCE</th></tr>
        <tr><td>December 2026</td><td>2.71</td><td>3.18</td><td>2.44</td><td>2.76</td></tr>
      </table>
    `;
    const points = parseClevelandFedNowcast(html);
    expect(points).toEqual([
      { release: "cpi", period: "2026-12", metric: "headline_mm", consensus: 0.28 },
      { release: "cpi", period: "2026-12", metric: "core_mm", consensus: 0.24 },
      { release: "pce", period: "2026-12", metric: "headline_mm", consensus: 0.22 },
      { release: "pce", period: "2026-12", metric: "core_mm", consensus: 0.21 },
      { release: "cpi", period: "2026-12", metric: "headline_yy", consensus: 2.71 },
      { release: "cpi", period: "2026-12", metric: "core_yy", consensus: 3.18 },
      { release: "pce", period: "2026-12", metric: "headline_yy", consensus: 2.44 },
      { release: "pce", period: "2026-12", metric: "core_yy", consensus: 2.76 },
    ]);
  });

  it("parses Atlanta Fed GDPNow sentence and compact formats", () => {
    const sentenceHtml = `<p>The GDPNow model estimate for real GDP growth (seasonally adjusted annual rate) in the fourth quarter of 2026 is 3.2 percent on December 16.</p>`;
    expect(parseAtlantaFedGdpNow(sentenceHtml)).toEqual([
      { release: "gdp", period: "2026-Q4", metric: "real_qq_saar", consensus: 3.2 },
    ]);

    const compactHtml = `<div>Latest estimate: 2.4 percent — Q1 2027</div>`;
    expect(parseAtlantaFedGdpNow(compactHtml)).toEqual([
      { release: "gdp", period: "2027-Q1", metric: "real_qq_saar", consensus: 2.4 },
    ]);
  });
});

describe("FOMC minutes & Fed speeches parsers", () => {
  it("computes 3-week FOMC minutes release date and skips holidays", () => {
    expect(fomcMinutesReleaseDate("2026-12-09")).toBe("2026-12-30");
    // Dec 11 + 21 days = Jan 1 (New Year's Day holiday) -> shifts to next business day
    expect(fomcMinutesReleaseDate("2025-12-11")).toBe("2026-01-02");
  });

  it("parses FOMC minutes HTML and classifies hawkish vs dovish tone", () => {
    const html = `<html><body>
      <h1>Minutes of the Federal Open Market Committee</h1>
      <p>Participants' Views on Current Conditions: Several participants noted that inflation remains elevated and pointed to upside risks to inflation, supporting a restrictive stance and potential further tightening.</p>
    </body></html>`;
    const parsed = parseFomcMinutes(
      "2026-12-09",
      html,
      "https://www.federalreserve.gov/monetarypolicy/fomcminutes20261209.htm",
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.tone).toBe("hawkish");
    expect(parsed?.hawkish_count).toBeGreaterThanOrEqual(3);
    expect(parsed?.headline).toContain("hawkish tone");
  });

  it("parses Fed speeches RSS XML", () => {
    const xml = `<rss><channel>
      <item>
        <title>Chair Jerome H. Powell: Economic Outlook and Monetary Policy</title>
        <link>https://www.federalreserve.gov/newsevents/speech/powell20261215a.htm</link>
        <pubDate>Tue, 15 Dec 2026 17:00:00 GMT</pubDate>
        <description>At the Economic Club of New York, New York</description>
      </item>
    </channel></rss>`;
    const speeches = parseFedSpeechesRss(xml);
    expect(speeches).toHaveLength(1);
    expect(speeches[0]).toMatchObject({
      speaker: "Chair Jerome H. Powell",
      title: "Economic Outlook and Monetary Policy",
      location: "Economic Club of New York",
      url: "https://www.federalreserve.gov/newsevents/speech/powell20261215a.htm",
    });
  });
});

describe("Phase 2 DB, API, webhook retries, and dashboard", () => {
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

  it("respects consensus priority: Trading Economics beats nowcast and nowcast never overwrites TE", async () => {
    await applyConsensus(db, [{ release: "cpi", period: "2027-03", metric: "headline_mm", consensus: 0.25 }], "nowcast");
    await applyConsensus(db, [{ release: "cpi", period: "2027-03", metric: "headline_mm", consensus: 0.3 }], "trading-economics");
    // A later nowcast refresh must NOT overwrite Trading Economics
    await applyConsensus(db, [{ release: "cpi", period: "2027-03", metric: "headline_mm", consensus: 0.2 }], "nowcast");

    const pub = await publishLatest(
      db,
      "cpi",
      [{ period: "2027-03", values: { headline_mm: 0.4 } }],
      "bls-news",
    );
    expect(pub.print?.metrics.headline_mm.consensus).toBe(0.3);
    expect(pub.print?.metrics.headline_mm.surprise).toBe(0.1);
  });

  it("stores and serves FOMC minutes, Fed speeches, and /dashboard", async () => {
    const headers = { "x-api-key": "test-key" };

    await upsertFomcMinutes(db, {
      meeting_date: "2026-12-09",
      released_at: "2026-12-30T19:00:00.000Z",
      captured_at: "2026-12-30T19:00:01.000Z",
      minutes_url: "https://www.federalreserve.gov/monetarypolicy/fomcminutes20261209.htm",
      summary_text: "Participants noted disinflation and a cooling labor market.",
      hawkish_count: 0,
      dovish_count: 3,
      tone: "dovish",
      source_url: "https://www.federalreserve.gov/monetarypolicy/fomcminutes20261209.htm",
    });

    const minRes = await app.inject({ method: "GET", url: "/fomc/minutes/latest", headers });
    expect(minRes.statusCode).toBe(200);
    expect(minRes.json().tone).toBe("dovish");

    const first = await upsertFedSpeech(db, {
      id: "speech-1",
      published_at: "2026-12-15T17:00:00.000Z",
      speaker: "Chair Jerome H. Powell",
      title: "Economic Outlook",
      location: "New York",
      url: "https://www.federalreserve.gov/newsevents/speech/powell20261215a.htm",
    });
    const second = await upsertFedSpeech(db, {
      id: "speech-1",
      published_at: "2026-12-15T17:00:00.000Z",
      speaker: "Chair Jerome H. Powell",
      title: "Economic Outlook",
      location: "New York",
      url: "https://www.federalreserve.gov/newsevents/speech/powell20261215a.htm",
    });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);

    const speechRes = await app.inject({ method: "GET", url: "/fed/speeches?limit=5", headers });
    expect(speechRes.statusCode).toBe(200);
    expect(speechRes.json().speeches[0].speaker).toBe("Chair Jerome H. Powell");

    const dash = await app.inject({ method: "GET", url: "/dashboard" });
    expect(dash.statusCode).toBe(200);
    expect(dash.headers["content-type"]).toContain("text/html");
    expect(dash.body).toContain("US MACRO FEED");
  });

  it("retries transient 503 webhook failures, logs dead letters on permanent failure, and exposes /webhooks/deliveries", async () => {
    await addWebhook(db, "hook-1", "https://example.com/macro");

    // Attempt 1 -> 503, Attempt 2 -> 503, Attempt 3 -> 200
    let calls = 0;
    const flakyFetch = (async () => {
      calls += 1;
      return new Response("ok", { status: calls < 3 ? 503 : 200 });
    }) as typeof fetch;

    await deliverWebhooks(
      db,
      "test-webhook-secret",
      { type: "print", release: "cpi", period: "2027-03", created: true, at: new Date().toISOString() },
      { retryDelaysMs: [1, 1], fetchImpl: flakyFetch, skipPublicCheck: true },
    );

    const delivered = await listWebhookDeliveries(db, { status: "delivered" });
    expect(delivered).toHaveLength(1);
    expect(delivered[0].attempts).toBe(3);
    expect(delivered[0].http_status).toBe(200);

    // Permanent 400 fails fast in 1 attempt and lands in failed log
    const badFetch = (async () => new Response("bad", { status: 400 })) as typeof fetch;
    await deliverWebhooks(
      db,
      "test-webhook-secret",
      { type: "fomc", meeting_date: "2026-12-09", created: true, at: new Date().toISOString() },
      { retryDelaysMs: [1, 1], fetchImpl: badFetch, skipPublicCheck: true },
    );

    const failedRes = await app.inject({
      method: "GET",
      url: "/webhooks/deliveries?status=failed",
      headers: { "x-api-key": "test-key" },
    });
    expect(failedRes.statusCode).toBe(200);
    expect(failedRes.json().deliveries).toHaveLength(1);
    expect(failedRes.json().deliveries[0]).toMatchObject({
      status: "failed",
      attempts: 1,
      http_status: 400,
    });
  });
});

import { describe, expect, it } from "vitest";
import { parseBlsNewsRelease } from "../src/fast-parsers.js";
import { blendNowcastPoints, parseAtlantaFedGdpNow, parseClevelandFedNowcast } from "../src/nowcast.js";
import { deriveBea, fredActuals, parseBeaResponse, parseBlsResponse, parseFomcStatement } from "../src/parsers.js";
import { hasBeaGdpEstimateInRss } from "../src/sources.js";
import { parseTreasuryAuctions } from "../src/treasury.js";

describe("Data accuracy regressions", () => {
  it("deriveBea does not let Market-based PCE overwrite official Core PCE or Headline PCE", () => {
    const rows = parseBeaResponse({
      BEAAPI: {
        Results: {
          Data: [
            { TableName: "T20807", Frequency: "M", LineNumber: "1", LineDescription: "Personal consumption expenditures (PCE)", TimePeriod: "2026M11", DataValue: "0.1" },
            { TableName: "T20807", Frequency: "M", LineNumber: "25", LineDescription: "PCE excluding food and energy", TimePeriod: "2026M11", DataValue: "0.2" },
            { TableName: "T20807", Frequency: "M", LineNumber: "27", LineDescription: "Market-based PCE excluding food and energy", TimePeriod: "2026M11", DataValue: "0.3" },
            { TableName: "T20804", Frequency: "M", LineNumber: "1", LineDescription: "Personal consumption expenditures (PCE)", TimePeriod: "2026M11", DataValue: "128.5" },
            { TableName: "T20804", Frequency: "M", LineNumber: "1", LineDescription: "Personal consumption expenditures (PCE)", TimePeriod: "2025M11", DataValue: "123.8" },
            { TableName: "T20804", Frequency: "M", LineNumber: "25", LineDescription: "PCE excluding food and energy", TimePeriod: "2026M11", DataValue: "127.6" },
            { TableName: "T20804", Frequency: "M", LineNumber: "25", LineDescription: "PCE excluding food and energy", TimePeriod: "2025M11", DataValue: "123.4" },
            { TableName: "T20804", Frequency: "M", LineNumber: "27", LineDescription: "Market-based PCE excluding food and energy", TimePeriod: "2026M11", DataValue: "126.9" },
            { TableName: "T20804", Frequency: "M", LineNumber: "27", LineDescription: "Market-based PCE excluding food and energy", TimePeriod: "2025M11", DataValue: "122.9" },
            { TableName: "T10101", Frequency: "Q", LineNumber: "1", LineDescription: "Gross domestic product", TimePeriod: "2026Q3", DataValue: "4.3" },
            { TableName: "T20307", Frequency: "Q", LineNumber: "25", LineDescription: "PCE excluding food and energy", TimePeriod: "2026Q3", DataValue: "2.9" },
            { TableName: "T20307", Frequency: "Q", LineNumber: "27", LineDescription: "Market-based PCE excluding food and energy", TimePeriod: "2026Q3", DataValue: "2.4" },
          ],
        },
      },
    });
    const derived = deriveBea(rows);
    const pce = derived.pce.find((r) => r.period === "2026-11");
    expect(pce?.values.headline_mm).toBe(0.1);
    expect(pce?.values.core_mm).toBe(0.2);
    expect(pce?.values.headline_yy).toBe(3.8);
    expect(pce?.values.core_yy).toBe(3.4);

    const gdp = derived.gdp.find((r) => r.period === "2026-Q3");
    expect(gdp?.values.real_qq_saar).toBe(4.3);
    expect(gdp?.values.core_pce_qq).toBe(2.9);
  });

  it("parseClevelandFedNowcast separates MoM and YoY via <caption> and skips Quarterly tables", () => {
    const html = `
      <table class="table-default">
        <caption>Inflation, month-over-month percent change</caption>
        <thead><tr><th>Month</th><th>CPI</th><th>Core CPI</th><th>PCE</th><th>Core PCE</th><th>Updated</th></tr></thead>
        <tbody>
          <tr><td>November 2026</td><td></td><td></td><td>0.06</td><td>0.25</td><td>12/22</td></tr>
        </tbody>
      </table>
      <table class="table-default">
        <caption>Inflation, year-over-year percent change</caption>
        <thead><tr><th>Month</th><th>CPI</th><th>Core CPI</th><th>PCE</th><th>Core PCE</th><th>Updated</th></tr></thead>
        <tbody>
          <tr><td>November 2026</td><td></td><td></td><td>3.70</td><td>3.36</td><td>12/22</td></tr>
        </tbody>
      </table>
      <table class="table-default">
        <caption>Quarterly annualized percent change</caption>
        <thead><tr><th>Quarter</th><th>CPI</th><th>Core CPI</th><th>PCE</th><th>Core PCE</th><th>Updated</th></tr></thead>
        <tbody>
          <tr><td>2026:Q4</td><td>3.56</td><td>3.49</td><td>3.48</td><td>3.49</td><td>12/22</td></tr>
        </tbody>
      </table>
    `;
    const points = blendNowcastPoints(parseClevelandFedNowcast(html));
    expect(points).toEqual([
      { release: "pce", period: "2026-11", metric: "headline_mm", consensus: 0.06 },
      { release: "pce", period: "2026-11", metric: "core_mm", consensus: 0.25 },
      { release: "pce", period: "2026-11", metric: "headline_yy", consensus: 3.7 },
      { release: "pce", period: "2026-11", metric: "core_yy", consensus: 3.36 },
    ]);
  });

  it("parseAtlantaFedGdpNow extracts estimate from chart alt attribute", () => {
    const html = `<img src="/gdpnow.webp" alt="On December 17, the GDPNow model estimate for real GDP growth in the fourth quarter of 2026 is 1.5 percent." />`;
    expect(parseAtlantaFedGdpNow(html)).toEqual([
      { release: "gdp", period: "2026-Q4", metric: "real_qq_saar", consensus: 1.5 },
    ]);
  });

  it("parseBlsResponse ignores M13 annual averages", () => {
    const obs = parseBlsResponse({
      Results: {
        series: [
          {
            seriesID: "LNS14000000",
            data: [
              { year: "2025", period: "M13", value: "4.1" },
              { year: "2025", period: "M12", value: "4.0" },
            ],
          },
        ],
      },
    });
    expect(obs).toEqual([{ series: "LNS14000000", period: "2025-12", value: 4 }]);
  });

  it("fredActuals uses calendar dates rather than array offsets when months are missing", () => {
    const rows = fredActuals(
      [
        { date: "2026-09-01", value: 100 },
        // 2026-10 missing
        { date: "2026-11-01", value: 102 },
      ],
      "headline_mm",
      "mom",
      "monthly",
    );
    expect(rows).toEqual([]);
  });

  it("parseFomcStatement parses basis points without multiplying by 100", () => {
    const html = `<p>The Committee decided to raise the target range for the federal funds rate by 25 basis points to 4 to 4-1/4 percent.</p>`;
    const parsed = parseFomcStatement(html);
    expect(parsed?.changeBps).toBe(25);
    expect(parsed?.targetLow).toBe(4);
    expect(parsed?.targetHigh).toBe(4.25);
  });

  it("fast-path BLS parsers handle unchanged NFP, cents AHE, and Windows-1252 dashes in JOLTS/ECI", () => {
    const jobsHtml = `<pre>THE EMPLOYMENT SITUATION - NOVEMBER 2026
Total nonfarm payroll employment was essentially unchanged in November (-6,000), and the unemployment rate changed little at 4.0 percent.
In November, average hourly earnings for all employees on private nonfarm payrolls increased by 8 cents, or 0.2 percent, to $38.10. Over the past 12 months, average hourly earnings have increased by 3.0 percent.</pre>`;
    expect(parseBlsNewsRelease("jobs", jobsHtml)).toEqual({
      period: "2026-11",
      values: { nfp: -6, unemployment: 4, ahe_mm: 0.2, ahe_yy: 3 },
    });

    const joltsHtml = `<pre>JOB OPENINGS AND LABOR TURNOVER \uFFFD OCTOBER 2026
The number of job openings was little changed at 7.7 million in October. Hires and total separations changed little at 5.4 million and 5.2 million, respectively. Within separations, quits (3.3 million) were little changed.</pre>`;
    expect(parseBlsNewsRelease("jolts", joltsHtml)).toEqual({
      period: "2026-10",
      values: { openings: 7700, hires: 5400, quits: 3300 },
    });

    const eciHtml = `<pre>EMPLOYMENT COST INDEX \uFFFD SEPTEMBER 2026
Compensation costs for civilian workers increased 0.8 percent, seasonally adjusted, for the 3-month period ending in September 2026. Wages and salaries increased 0.7 percent.
Compensation costs for civilian workers increased 3.4 percent, not seasonally adjusted, for the 12-month period ending in September 2026.</pre>`;
    expect(parseBlsNewsRelease("eci", eciHtml)).toEqual({
      period: "2026-Q3",
      values: { total_comp_qq: 0.8, wages_qq: 0.7, total_comp_yy: 3.4 },
    });
  });

  it("parseTreasuryAuctions skips unpublished upcoming auctions", () => {
    const auctions = parseTreasuryAuctions({
      data: [
        { cusip: "912828XXX", issue_date: "2026-12-31", security_type: "Note", security_term: "5-Year", high_yield: null, bid_to_cover_ratio: null },
        { cusip: "912828YYY", issue_date: "2026-12-15", security_type: "Note", security_term: "10-Year", high_yield: "4.512", bid_to_cover_ratio: "2.52" },
      ],
    });
    expect(auctions).toHaveLength(1);
    expect(auctions[0]?.cusip).toBe("912828YYY");
  });

  it("hasBeaGdpEstimateInRss matches BEA third estimate RSS title", () => {
    const xml = `<rss><channel><item><title>GDP, (Third Estimate), Industries, Corporate Profits, State GDP, and State Personal Income, 3rd Quarter 2026</title></item></channel></rss>`;
    expect(hasBeaGdpEstimateInRss(xml, "2026-Q3", "third")).toBe(true);
    expect(hasBeaGdpEstimateInRss(xml, "2026-Q3", "second")).toBe(false);
    expect(hasBeaGdpEstimateInRss(xml, "2026-Q4", "third")).toBe(false);
  });
});

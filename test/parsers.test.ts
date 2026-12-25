import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { mapTradingEconomics, referencePeriod } from "../src/consensus.js";
import { atNewYork, claimsReleaseDates, inPollWindow, ruleCalendar } from "../src/domain.js";
import { ismPeriodFromText, parseIsmReport } from "../src/ism.js";
import {
  deriveBea,
  deriveCpi,
  deriveEci,
  deriveJobs,
  derivePpi,
  deriveRetail,
  parseBeaResponse,
  parseBlsIcs,
  parseBlsResponse,
  parseCensusRows,
  parseDolClaims,
  parseFomcCalendar,
  parseFomcStatement,
  parseFredObservations,
  parseIcsCalendar,
  parseRetailSchedule,
  parseSepTable,
  fredActuals,
  parseFredCsv,
} from "../src/parsers.js";

describe("BLS", () => {
  it("parses the v2 payload and derives CPI, jobs, PPI, and ECI", () => {
    const payload = {
      status: "REQUEST_SUCCEEDED",
      Results: {
        series: [
          {
            seriesID: "CUSR0000SA0",
            data: [
              { year: "2026", period: "M11", value: "337.196" },
              { year: "2026", period: "M10", value: "337.476" },
            ],
          },
          {
            seriesID: "CUUR0000SA0",
            data: [
              { year: "2026", period: "M11", value: "336.040" },
              { year: "2025", period: "M11", value: "320.000" },
            ],
          },
        ],
      },
    };
    const observations = parseBlsResponse(payload);
    const cpi = deriveCpi(observations);
    const november = cpi.find((row) => row.period === "2026-11");
    expect(november?.values.headline_mm).toBe(-0.1);
    expect(november?.values.headline_yy).toBeCloseTo(5.0, 1);

    const jobs = deriveJobs([
      { series: "CES0000000001", period: "2026-11", value: 159209 },
      { series: "CES0000000001", period: "2026-10", value: 159100 },
      { series: "LNS14000000", period: "2026-11", value: 4 },
      { series: "CES0500000003", period: "2026-11", value: 38.1 },
      { series: "CES0500000003", period: "2026-10", value: 37.9 },
      { series: "CES0500000003", period: "2025-11", value: 36.5 },
    ]);
    expect(jobs.find((row) => row.period === "2026-11")?.values).toMatchObject({
      nfp: 109,
      unemployment: 4,
    });

    const ppi = derivePpi([
      { series: "WPSFD4", period: "2026-11", value: 159.731 },
      { series: "WPSFD4", period: "2026-10", value: 159.931 },
      { series: "WPUFD4", period: "2026-11", value: 159.184 },
      { series: "WPUFD4", period: "2025-11", value: 151.0 },
      { series: "WPSFD49104", period: "2026-11", value: 156.991 },
      { series: "WPSFD49104", period: "2026-10", value: 156.8 },
      { series: "WPUFD49104", period: "2026-11", value: 156.654 },
      { series: "WPUFD49104", period: "2025-11", value: 150.0 },
    ]);
    expect(ppi.find((row) => row.period === "2026-11")?.values.final_demand_mm).toBe(-0.1);

    const eci = deriveEci([
      { series: "CIS1010000000000Q", period: "2026-Q3", value: 0.8 },
      { series: "CIS1020000000000Q", period: "2026-Q3", value: 0.7 },
      { series: "CIU1010000000000A", period: "2026-Q3", value: 3.4 },
    ]);
    expect(eci[0]?.values).toEqual({ total_comp_qq: 0.8, wages_qq: 0.7, total_comp_yy: 3.4 });
  });

  it("reads a BLS release calendar", () => {
    const ics = `BEGIN:VCALENDAR
BEGIN:VEVENT
SUMMARY:Consumer Price Index
DTSTART:20261210T133000Z
END:VEVENT
END:VCALENDAR`;
    const entries = parseBlsIcs(ics);
    expect(entries[0]).toMatchObject({ release: "cpi", date: "2026-12-10", time: "08:30", period: "2026-11" });
  });
});

describe("BEA", () => {
  it("reads PCE percent changes, spending levels, and GDP", () => {
    const rows = parseBeaResponse({
      BEAAPI: {
        Results: {
          Data: [
            { TableName: "T20807", Frequency: "M", LineNumber: "1", LineDescription: "Personal consumption expenditures (PCE)", TimePeriod: "2026M10", DataValue: "0.3" },
            { TableName: "T20807", Frequency: "M", LineNumber: "25", LineDescription: "PCE excluding food and energy", TimePeriod: "2026M10", DataValue: "0.3" },
            { TableName: "T20804", Frequency: "M", LineNumber: "1", LineDescription: "Personal consumption expenditures (PCE)", TimePeriod: "2026M10", DataValue: "128.0" },
            { TableName: "T20804", Frequency: "M", LineNumber: "1", LineDescription: "Personal consumption expenditures (PCE)", TimePeriod: "2025M10", DataValue: "123.3" },
            { TableName: "T20804", Frequency: "M", LineNumber: "25", LineDescription: "PCE excluding food and energy", TimePeriod: "2026M10", DataValue: "127.0" },
            { TableName: "T20804", Frequency: "M", LineNumber: "25", LineDescription: "PCE excluding food and energy", TimePeriod: "2025M10", DataValue: "122.9" },
            { TableName: "T20805", Frequency: "M", LineNumber: "1", LineDescription: "Personal consumption expenditures (PCE)", TimePeriod: "2026M10", DataValue: "21000" },
            { TableName: "T20805", Frequency: "M", LineNumber: "1", LineDescription: "Personal consumption expenditures (PCE)", TimePeriod: "2026M09", DataValue: "20937" },
            { TableName: "T10101", Frequency: "Q", LineNumber: "1", LineDescription: "Gross domestic product", TimePeriod: "2026Q3", DataValue: "4.3" },
            { TableName: "T20307", Frequency: "Q", LineNumber: "25", LineDescription: "PCE excluding food and energy", TimePeriod: "2026Q3", DataValue: "2.5" },
          ],
        },
      },
    });
    const derived = deriveBea(rows);
    expect(derived.pce.find((row) => row.period === "2026-10")?.values).toMatchObject({
      headline_mm: 0.3,
      core_mm: 0.3,
      headline_yy: 3.8,
      spending_mm: 0.3,
    });
    expect(derived.gdp[0]).toMatchObject({ period: "2026-Q3", values: { real_qq_saar: 4.3, core_pce_qq: 2.5 } });
  });

  it("reads the BEA calendar", () => {
    const ics = `BEGIN:VCALENDAR
BEGIN:VEVENT
SUMMARY:Personal Income and Outlays\\, October 2026
DTSTART:20261125T133000Z
END:VEVENT
BEGIN:VEVENT
SUMMARY:GDP (Second Estimate) and Corporate Profits\\, 3rd Quarter 2026
DTSTART:20261125T133000Z
END:VEVENT
END:VCALENDAR`;
    const entries = parseIcsCalendar(ics);
    expect(entries.map((entry) => [entry.release, entry.period, entry.date, entry.time, entry.estimate])).toEqual([
      ["pce", "2026-10", "2026-11-25", "08:30", null],
      ["gdp", "2026-Q3", "2026-11-25", "08:30", "second"],
    ]);
  });
});

describe("Census retail", () => {
  it("computes headline, ex-autos, and the control group from MARTS levels", () => {
    const payload = [
      ["cell_value", "data_type_code", "category_code", "seasonally_adj", "time"],
      ...levels("2026-10", 748693, 137724, 44399, 68261, 93301),
      ...levels("2026-11", 748738, 137693, 44345, 64667, 94059),
    ];
    const actuals = deriveRetail(parseCensusRows(payload));
    expect(actuals.find((row) => row.period === "2026-11")?.values).toEqual({
      headline_mm: 0,
      ex_autos_mm: 0,
      control_mm: 0.7,
    });
  });

  it("reads the retail release schedule", () => {
    const html = `<h2>Advance Monthly Retail Trade Report</h2>
      <td>November 2026</td><td>December 16, 2026</td>
      <h2>Monthly Retail Trade Report</h2>`;
    expect(parseRetailSchedule(html)[0]).toMatchObject({ release: "retail", period: "2026-11", date: "2026-12-16", time: "08:30" });
  });
});

describe("DOL and FRED", () => {
  it("parses the weekly claims release text", () => {
    const text = `In the week ending December 12, 2026, the advance figure for seasonally adjusted initial claims was 220,000, a decrease of 5,000.
      The advance number for seasonally adjusted insured unemployment during the week ending December 5, 2026 was 1,910,000.`;
    expect(parseDolClaims(text)).toMatchObject({
      period: "2026-12-12",
      values: { initial: 220000, continuing: 1910000 },
      detail: { continuing_week: "2026-12-05" },
    });
  });

  it("parses FRED observations and a level series", () => {
    const points = parseFredObservations({
      observations: [
        { date: "2026-12-05", value: "1910000" },
        { date: "2026-12-12", value: "." },
        { date: "2026-12-12", value: "220000" },
      ],
    });
    expect(points).toHaveLength(2);
    const actuals = fredActuals(points, "initial", "level", "weekly", 0);
    expect(actuals.at(-1)?.values.initial).toBe(220000);
  });
});

describe("Federal Reserve", () => {
  it("parses the December 9 2026 statement", async () => {
    const html = await readFile("test/fixtures/fomc-statement.html", "utf8");
    expect(parseFomcStatement(html)).toEqual({
      targetLow: 4,
      targetHigh: 4.25,
      changeBps: 25,
      voteFor: 12,
      voteAgainst: 0,
      dissents: [],
    });
    const classic = parseFomcStatement(
      "The Committee decided to lower the target range for the federal funds rate by 1/4 percentage point to 4-1/4 to 4-1/2 percent. Voting against this action was Governor Michelle W. Bowman.",
    );
    expect(classic).toMatchObject({ targetLow: 4.25, targetHigh: 4.5, changeBps: -25, dissents: ["Michelle W. Bowman"] });
  });

  it("parses SEP medians, including a blank longer-run core PCE cell", async () => {
    const html = await readFile("test/fixtures/sep-table.html", "utf8");
    const sep = parseSepTable(html);
    expect(sep?.medians.gdp).toMatchObject({ "2026": 2.9, longer_run: 2.2 });
    expect(sep?.medians.core_pce).toMatchObject({ "2026": 3.3, "2029": 2.0, longer_run: null });
    expect(sep?.medians.federal_funds.longer_run).toBe(3.4);
  });

  it("reads meeting dates and which meetings publish projections", () => {
    const html = `<a id="1">2026 FOMC Meetings</a>
      <div class="row fomc-meeting">
        <div class="fomc-meeting__month"><strong>December</strong></div>
        <div class="fomc-meeting__date">8-9*</div>
        <a href="/newsevents/pressreleases/monetary20261209a.htm">HTML</a>
        Projection Materials
      </div>`;
    expect(parseFomcCalendar(html)[0]).toMatchObject({
      date: "2026-12-09",
      sep: true,
      statementUrl: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm",
    });
  });
});

describe("ISM", () => {
  it("isolates the Report On Business wording for manufacturing and services", () => {
    const manufacturing = parseIsmReport(
      `<p>The November Manufacturing PMI® registered 48.4 percent in November 2026.</p>
       <p>The New Orders Index registered 47.2 percent.</p>
       <p>The Prices Index registered 58.1 percent.</p>
       <p>The Employment Index registered 46.0 percent.</p>`,
    );
    expect(manufacturing).toEqual({
      kind: "manufacturing",
      metrics: { headline: 48.4, prices: 58.1, new_orders: 47.2, employment: 46 },
    });
    const services = parseIsmReport(`<p>The Services PMI® registered 52.6 percent.</p>`);
    expect(services?.kind).toBe("services");
    expect(services?.metrics.headline).toBe(52.6);
  });

  it("parses PR Newswire AT A GLANCE summary tables for manufacturing and services", () => {
    const mfgHtml = `
      <title>Manufacturing PMI&reg; at 55.4%; November 2026 ISM&reg; Manufacturing PMI&reg; Report</title>
      <table>
        <tr><td>Index</td><td>Series Index Nov</td><td>Series Index Oct</td></tr>
        <tr><td>Manufacturing PMI&reg;</td><td>55.4</td><td>55.5</td></tr>
        <tr><td>New Orders</td><td>56.9</td><td>55.5</td></tr>
        <tr><td>Employment</td><td>54.2</td><td>52.4</td></tr>
        <tr><td>Prices</td><td>70.2</td><td>75.2</td></tr>
      </table>
    `;
    expect(parseIsmReport(mfgHtml)).toEqual({
      kind: "manufacturing",
      metrics: { headline: 55.4, prices: 70.2, new_orders: 56.9, employment: 54.2 },
    });
    expect(ismPeriodFromText(mfgHtml, null)).toBe("2026-11");

    const svcHtml = `
      <title>Services PMI&reg; at 55.8%; November 2026 ISM&reg; Services PMI&reg; Report</title>
      <table>
        <tr><td>Services PMI&reg;</td><td>55.8</td><td>54.5</td><td>+1.3</td><td>Growing</td><td>Faster</td><td>29</td><td>55.4</td></tr>
        <tr><td>New Orders</td><td>61.9</td><td>55.9</td><td>+6.0</td><td>Growing</td><td>Faster</td><td>18</td><td>56.9</td></tr>
        <tr><td>Employment</td><td>48.9</td><td>51.4</td><td>-2.5</td><td>Contracting</td><td>From Growing</td><td>1</td><td>54.2</td></tr>
        <tr><td>Prices</td><td>68.5</td><td>73.0</td><td>-4.5</td><td>Increasing</td><td>Slower</td><td>114</td><td>70.2</td></tr>
      </table>
    `;
    expect(parseIsmReport(svcHtml)).toEqual({
      kind: "services",
      metrics: { headline: 55.8, prices: 68.5, new_orders: 61.9, employment: 48.9 },
    });
    expect(ismPeriodFromText(svcHtml, null)).toBe("2026-11");
  });
});

describe("consensus provider", () => {
  it("maps Trading Economics forecasts and ignores its own model", () => {
    const points = mapTradingEconomics([
      { Date: "2026-12-10T13:30:00", Country: "United States", Event: "Inflation Rate MoM", Reference: "Nov", Forecast: "0.3" },
      { Date: "2026-12-10T13:30:00", Country: "United States", Event: "Non Farm Payrolls", Reference: "Nov", Forecast: "180K" },
      { Date: "2026-12-17T13:30:00", Country: "United States", Event: "Initial Jobless Claims", Reference: "Dec 12", Forecast: "220" },
      { Date: "2026-12-10T13:30:00", Country: "Canada", Event: "Inflation Rate MoM", Reference: "Nov", Forecast: "0.2" },
    ]);
    expect(points).toEqual([
      { release: "cpi", period: "2026-11", metric: "headline_mm", consensus: 0.3 },
      { release: "jobs", period: "2026-11", metric: "nfp", consensus: 180 },
      { release: "claims", period: "2026-12-12", metric: "initial", consensus: 220000 },
    ]);
    expect(referencePeriod("2026-11-25T13:30:00Z", "Q3", "gdp")).toBe("2026-Q3");
  });
});

describe("New York time", () => {
  it("keeps 8:30am on the right UTC instant across DST", () => {
    expect(atNewYork("2026-01-15", "08:30").toUTC().toISO()).toBe("2026-01-15T13:30:00.000Z");
    expect(atNewYork("2026-07-15", "08:30").toUTC().toISO()).toBe("2026-07-15T12:30:00.000Z");
  });

  it("opens the poll window at the scheduled instant and closes it 30 minutes later", () => {
    const start = atNewYork("2026-12-16", "08:30");
    expect(inPollWindow(start, "2026-12-16", "08:30", 30)).toBe(true);
    expect(inPollWindow(start.minus({ seconds: 1 }), "2026-12-16", "08:30", 30)).toBe(false);
    expect(inPollWindow(start.plus({ minutes: 30 }), "2026-12-16", "08:30", 30)).toBe(false);
  });

  it("moves a Thursday claims release to Wednesday when Thursday is a holiday", () => {
    const dates = claimsReleaseDates("2026-11-23", "2026-11-27");
    expect(dates).toEqual(["2026-11-25"]);
    const january = ruleCalendar("2027-01-01", "2027-01-10");
    expect(january.find((entry) => entry.release === "ism_manufacturing")).toMatchObject({
      date: "2027-01-04",
      period: "2026-12",
      time: "10:00",
    });
    expect(january.find((entry) => entry.release === "ism_services")?.date).toBe("2027-01-06");
  });
});

function levels(period: string, total: number, autos: number, building: number, gas: number, food: number): string[][] {
  const row = (category: string, value: number) => [String(value), "SM", category, "yes", period];
  return [
    row("44X72", total),
    row("441", autos),
    row("444", building),
    row("447", gas),
    row("722", food),
  ];
}

describe("parseFredCsv", () => {
  it("reads dated rows and skips blanks and missing values", () => {
    const csv = "observation_date,ICSA\n2026-11-28,201000\n2026-12-05,.\n2026-12-12,\n\n2026-12-19,193000\n";
    expect(parseFredCsv(csv)).toEqual([
      { date: "2026-11-28", value: 201000 },
      { date: "2026-12-19", value: 193000 },
    ]);
  });
});

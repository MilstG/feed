// Rebuilds data/history.json from FRED's public CSV downloads. Run after `npm run build`.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { parseFredCsv } from "../dist/parsers.js";
import { FRED_SERIES, HISTORY_YEARS, fredHistory } from "../dist/sources.js";

const start = `${new Date().getFullYear() - HISTORY_YEARS - 2}-01-01`;
const releases = {};
for (const [release, specs] of Object.entries(FRED_SERIES)) {
  const series = new Map();
  for (const { id } of specs) {
    if (series.has(id)) continue;
    const url = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${start}`;
    const csv = execFileSync("curl", ["-fsS", "--retry", "3", "-m", "60", url], { encoding: "utf8" });
    series.set(id, parseFredCsv(csv));
  }
  releases[release] = fredHistory(release, series).sort((a, b) => (a.period < b.period ? -1 : 1));
  console.log(release, releases[release].length, releases[release][0]?.period, releases[release].at(-1)?.period);
}
writeFileSync(
  new URL("../data/history.json", import.meta.url),
  `${JSON.stringify({ generated_at: new Date().toISOString(), source: "https://fred.stlouisfed.org/", releases })}\n`,
);

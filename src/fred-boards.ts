import { DateTime } from "luxon";
import type { AppConfig } from "./config.js";
import { redact } from "./config.js";
import { ZONE } from "./domain.js";
import { parseFredObservations } from "./parsers.js";

const USER_AGENT = "us-macro-feed/1.0 (personal research feed; contact via repository owner)";
const FRED_BASE = "https://api.stlouisfed.org/fred/series/observations";

export type FredBoardName = "housing" | "liquidity" | "vix";
export type FredObsPoint = [string, number];

// ---- Housing & Credit (7 FRED series) -----------------------------------------------------------

export interface HousingSeriesDef {
  k: string;
  sid: string;
  title: string;
  unit: string;
  freq: "d" | "w" | "m" | "q";
  dp: number;
  start: string;
  scale?: number;
  src: string;
  proxy?: string;
}

export const HOUSING_SERIES: HousingSeriesDef[] = [
  {
    k: "rate30",
    sid: "MORTGAGE30US",
    title: "30y fixed mortgage rate",
    unit: "%",
    freq: "w",
    dp: 2,
    start: "2005-01-01",
    src: "Freddie Mac PMMS via FRED",
    proxy: "Original panel is the 30y JUMBO average (Bankrate/Bloomberg, no public API). Conforming tracks it within ~20bp.",
  },
  {
    k: "sf",
    sid: "HOUST1F",
    title: "Single-family starts",
    unit: "M saar",
    freq: "m",
    dp: 3,
    start: "2000-01-01",
    scale: 0.001,
    src: "Census via FRED",
  },
  {
    k: "mf",
    sid: "HOUST5F",
    title: "Multifamily starts (5+)",
    unit: "M saar",
    freq: "m",
    dp: 3,
    start: "2000-01-01",
    scale: 0.001,
    src: "Census via FRED",
  },
  {
    k: "supply",
    sid: "MSACSR",
    title: "Months' supply — new homes",
    unit: "months",
    freq: "m",
    dp: 1,
    start: "2000-01-01",
    src: "Census via FRED",
    proxy: "Original panel is months' supply of EXISTING homes (NAR, not on FRED since 2022). New-home supply moves in the same direction at a different level.",
  },
  {
    k: "sales",
    sid: "HSN1F",
    title: "New single-family home sales",
    unit: "M saar",
    freq: "m",
    dp: 3,
    start: "2000-01-01",
    scale: 0.001,
    src: "Census via FRED",
    proxy: "Original panel is EXISTING home sales (NAR, off FRED since 2022). New-home sales are the public stand-in until a Zillow/Redfin feed is wired.",
  },
  {
    k: "price",
    sid: "MSPUS",
    title: "Median sales price of houses sold",
    unit: "$k",
    freq: "q",
    dp: 1,
    start: "2000-01-01",
    scale: 0.001,
    src: "Census/HUD via FRED",
    proxy: "Original panel is NAR median EXISTING-home price. Census median (new + existing, quarterly) runs higher but tracks the same cycle.",
  },
  {
    k: "spread",
    sid: "BAMLC0A4CBBB",
    title: "Credit spread proxy — BBB corporate OAS",
    unit: "bp",
    freq: "d",
    dp: 0,
    start: "2019-01-01",
    scale: 100,
    src: "ICE BofA via FRED",
    proxy: "Original panel is Deutsche Bank's fixed 2y non-QM spread (proprietary, no public series). ICE BofA BBB OAS is the proxy — same risk-premium cycle, different level.",
  },
];

export const HOUSING_MAX_AGE: Record<HousingSeriesDef["freq"], number> = {
  d: 30,
  w: 60,
  m: 180,
  q: 400,
};

export interface HousingSeriesPayload {
  k: string;
  sid: string;
  title: string;
  unit: string;
  freq: HousingSeriesDef["freq"];
  dp: number;
  src: string;
  proxy: string | null;
  n: number;
  obs: FredObsPoint[];
  last: { d: string; v: number };
  yoy: { v: number; d: string; pct: number | null; diff: number } | null;
  wow: { v: number; diff: number } | null;
  mom: { v: number; pct: number | null } | null;
  lo: { d: string; v: number };
  hi: { d: string; v: number };
}

export interface HousingBoardPayload {
  series: Record<string, HousingSeriesPayload>;
  missing: string[];
}

export function housingStaleAge(def: Pick<HousingSeriesDef, "freq">, lastD: string, nowMs = Date.now()): number {
  const days = Math.floor((nowMs - Date.parse(lastD)) / 86_400_000);
  const cap = HOUSING_MAX_AGE[def.freq] ?? 400;
  return days > cap ? days : 0;
}

export function dressHousingSeries(def: HousingSeriesDef, obs: FredObsPoint[]): HousingSeriesPayload {
  const sc = def.scale ?? 1;
  const pts: FredObsPoint[] = obs.map((o) => [o[0], +(o[1] * sc).toFixed(def.dp)]);
  const last = pts[pts.length - 1];
  const ms = Date.parse(last[0]);
  const back = (days: number): FredObsPoint | null => {
    const t = ms - days * 86_400_000;
    for (let i = pts.length - 2; i >= 0; i -= 1) {
      if (Date.parse(pts[i][0]) <= t) return pts[i];
    }
    return null;
  };
  const yAgo = back(365);
  const wAgo = def.freq === "d" || def.freq === "w" ? back(7) : null;
  const mAgo = def.freq === "m" ? back(28) : null;
  const pct = (a: FredObsPoint | null, b: FredObsPoint | null): number | null =>
    a && b && b[1] ? +(((a[1] / b[1]) - 1) * 100).toFixed(1) : null;
  let lo = pts[0];
  let hi = pts[0];
  for (const p of pts) {
    if (p[1] < lo[1]) lo = p;
    if (p[1] > hi[1]) hi = p;
  }
  return {
    k: def.k,
    sid: def.sid,
    title: def.title,
    unit: def.unit,
    freq: def.freq,
    dp: def.dp,
    src: def.src,
    proxy: def.proxy ?? null,
    n: pts.length,
    obs: pts,
    last: { d: last[0], v: last[1] },
    yoy: yAgo ? { v: yAgo[1], d: yAgo[0], pct: pct(last, yAgo), diff: +(last[1] - yAgo[1]).toFixed(def.dp) } : null,
    wow: wAgo ? { v: wAgo[1], diff: +(last[1] - wAgo[1]).toFixed(def.dp) } : null,
    mom: mAgo ? { v: mAgo[1], pct: pct(last, mAgo) } : null,
    lo: { d: lo[0], v: lo[1] },
    hi: { d: hi[0], v: hi[1] },
  };
}

// ---- Fed H.4.1 Liquidity (10 FRED series, normalised to $B) ------------------------------------

export interface LiquiditySeriesDef {
  k: string;
  sid: string;
  title: string;
  unit: "$B" | "%";
  scale: number;
  start: string;
  freq: "d" | "w" | "q";
}

export const LIQ_SERIES: LiquiditySeriesDef[] = [
  { k: "assets", sid: "WALCL", title: "Total assets", unit: "$B", scale: 0.001, start: "2002-12-18", freq: "w" },
  { k: "ust", sid: "TREAST", title: "Treasuries held", unit: "$B", scale: 0.001, start: "2002-12-18", freq: "w" },
  { k: "agency", sid: "FEDDT", title: "Agency debt", unit: "$B", scale: 0.001, start: "2002-12-18", freq: "w" },
  { k: "mbs", sid: "WSHOMCB", title: "MBS held", unit: "$B", scale: 0.001, start: "2002-12-18", freq: "w" },
  { k: "tga", sid: "WTREGEN", title: "Treasury General Account", unit: "$B", scale: 0.001, start: "2002-12-18", freq: "w" },
  { k: "rrp", sid: "RRPONTSYD", title: "ON RRP", unit: "$B", scale: 1, start: "2002-12-18", freq: "d" },
  { k: "gdp", sid: "GDP", title: "Nominal GDP", unit: "$B", scale: 1, start: "2002-01-01", freq: "q" },
  { k: "reserves", sid: "WRESBAL", title: "Bank reserves", unit: "$B", scale: 0.001, start: "2002-12-18", freq: "w" },
  { k: "sofr", sid: "SOFR", title: "SOFR", unit: "%", scale: 1, start: "2018-04-01", freq: "d" },
  { k: "iorb", sid: "IORB", title: "Interest on reserve balances", unit: "%", scale: 1, start: "2021-07-29", freq: "d" },
];

export interface LiquidityLevelPayload {
  sid: string;
  title: string;
  unit: "$B" | "%";
  freq: LiquiditySeriesDef["freq"];
  d: string;
  v: number;
  chg: number | null;
  obs?: FredObsPoint[];
}

export type LiquidityNetPoint = [string, number, number | null, number, number, number];

export interface LiquidityYtdItem {
  k: string;
  label: string;
  delta: number;
  effect: number;
  from: string;
  to: string;
}

export interface LiquidityDerivedPayload {
  net: LiquidityNetPoint[];
  last: { d: string; v: number; pctGdp: number | null };
  prev: { d: string; v: number } | null;
  peak: { d: string; pctGdp: number | null; v: number };
  ytd: { from: string | null; to: string; items: LiquidityYtdItem[]; net: number | null };
  qtEnd: string | null;
  sofrIorb: FredObsPoint[] | null;
}

export interface LiquidityBoardPayload {
  levels: Record<string, LiquidityLevelPayload>;
  derived: LiquidityDerivedPayload | null;
  missing: string[];
}

function liqAt<T extends [string, ...unknown[]]>(obs: T[], d: string): T | null {
  let lo = 0;
  let hi = obs.length - 1;
  let r: T | null = null;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (obs[m][0] <= d) {
      r = obs[m];
      lo = m + 1;
    } else {
      hi = m - 1;
    }
  }
  return r;
}

export function buildLiquidityDerived(raw: Record<string, FredObsPoint[]>): LiquidityDerivedPayload | null {
  const A = raw.assets;
  const T = raw.tga;
  const R = raw.rrp;
  const G = raw.gdp;
  if (!A?.length || !T?.length) return null;

  const net: LiquidityNetPoint[] = [];
  for (const [d, a] of A) {
    const t = liqAt(T, d);
    if (!t || Date.parse(d) - Date.parse(t[0]) > 7 * 86_400_000) continue;
    const rr = R?.length ? liqAt(R, d) : null;
    const r = rr && Date.parse(d) - Date.parse(rr[0]) <= 7 * 86_400_000 ? rr[1] : 0;
    const g = G?.length ? liqAt(G, d) : null;
    const n = a - t[1] - r;
    net.push([d, +n.toFixed(1), g && g[1] ? +((n / g[1]) * 100).toFixed(2) : null, +a.toFixed(1), +t[1].toFixed(1), +r.toFixed(1)]);
  }
  if (!net.length) return null;

  const last = net[net.length - 1];
  let peak = net[0];
  for (const p of net) {
    if (p[2] != null && (peak[2] == null || p[2] > peak[2])) peak = p;
  }
  const weekBack = new Date(Date.parse(last[0]) - 7 * 86_400_000).toISOString().slice(0, 10);
  const wk = liqAt(net, weekBack);
  const prev = wk && wk[0] !== last[0] ? wk : net[net.length - 2] ?? null;

  // YTD: last print on or before Jan 1 of current year -> latest, signed by liquidity effect
  const y0 = `${last[0].slice(0, 4)}-01-01`;
  const base = (obs?: FredObsPoint[]) => (obs?.length ? liqAt(obs, y0) : null);
  const cur = (obs?: FredObsPoint[]) => (obs?.length ? obs[obs.length - 1] : null);
  const items: LiquidityYtdItem[] = [];
  const push = (k: string, label: string, obs: FredObsPoint[] | undefined, drain: boolean) => {
    const b = base(obs);
    const c = cur(obs);
    if (!b || !c) return;
    const dv = c[1] - b[1];
    items.push({
      k,
      label,
      delta: +dv.toFixed(1),
      effect: +(drain ? -dv : dv).toFixed(1),
      from: b[0],
      to: c[0],
    });
  };
  push("ust", "Treasuries", raw.ust, false);
  push("agency", "Agency debt", raw.agency, false);
  push("mbs", "MBS", raw.mbs, false);
  push("tga", "TGA", raw.tga, true);
  push("rrp", "ON RRP", raw.rrp, true);

  const nb = liqAt(net, y0);
  const ytd = {
    from: nb ? nb[0] : null,
    to: last[0],
    items,
    net: nb ? +(last[1] - nb[1]).toFixed(1) : null,
  };

  // QT end: most recent date 13-week change in Treasury holdings turned non-negative after a decline
  let qtEnd: string | null = null;
  if (raw.ust && raw.ust.length > 30) {
    const u = raw.ust;
    for (let i = u.length - 1; i >= 13; i -= 1) {
      const ch = u[i][1] - u[i - 13][1];
      if (ch < -5) {
        qtEnd = i + 1 < u.length ? u[i + 1][0] : null;
        break;
      }
    }
    if (qtEnd && qtEnd === u[u.length - 1][0]) qtEnd = null;
  }

  // SOFR - IORB (bp) where both print
  let sofrIorb: FredObsPoint[] | null = null;
  if (raw.sofr?.length && raw.iorb?.length) {
    const I = raw.iorb;
    const firstI = I[0][0];
    sofrIorb = raw.sofr
      .filter((p) => p[0] >= firstI)
      .map((p) => {
        const iv = liqAt(I, p[0]);
        return iv ? ([p[0], +((p[1] - iv[1]) * 100).toFixed(0)] as FredObsPoint) : null;
      })
      .filter((x): x is FredObsPoint => x != null);
  }

  return {
    net,
    last: { d: last[0], v: last[1], pctGdp: last[2] },
    prev: prev ? { d: prev[0], v: prev[1] } : null,
    peak: { d: peak[0], pctGdp: peak[2], v: peak[1] },
    ytd,
    qtEnd,
    sofrIorb,
  };
}

/**
 * Most recent Thursday 16:45 America/New_York (just after the weekly H.4.1 release at ~16:30 ET).
 */
export function lastH41ReleaseMs(nowMs = Date.now()): number {
  const et = DateTime.fromMillis(nowMs, { zone: ZONE });
  // Luxon weekday: 1=Mon .. 4=Thu .. 7=Sun
  const backDays = (et.weekday - 4 + 7) % 7;
  const thisThu = et.minus({ days: backDays }).set({ hour: 16, minute: 45, second: 0, millisecond: 0 });
  const target = thisThu.toMillis() <= nowMs ? thisThu : thisThu.minus({ days: 7 });
  return target.toMillis();
}

// ---- VIX Close (FRED VIXCLS, 2019-present) ------------------------------------------------------

export const VIX_START_DATE = "2019-01-01";

export interface VixBoardPayload {
  sid: "VIXCLS";
  title: string;
  unit: "index";
  src: string;
  n: number;
  last: { d: string; v: number };
  obs: FredObsPoint[];
}

// ---- Serialized FRED Transport ------------------------------------------------------------------

let fredQueue: Promise<unknown> = Promise.resolve();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchFredSeriesObservations(
  seriesId: string,
  observationStart: string,
  apiKey: string,
  options?: { fetchImpl?: typeof fetch; paceMs?: number; timeoutMs?: number },
): Promise<FredObsPoint[]> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const paceMs = options?.paceMs ?? (options?.fetchImpl ? 0 : 150);
  const timeoutMs = options?.timeoutMs ?? 30_000;

  const run = async (): Promise<FredObsPoint[]> => {
    if (paceMs > 0) await sleep(paceMs);
    const params = new URLSearchParams({
      series_id: seriesId,
      observation_start: observationStart,
      sort_order: "asc",
      limit: "100000",
      file_type: "json",
      api_key: apiKey,
    });
    const url = `${FRED_BASE}?${params.toString()}`;
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0 && paceMs > 0) await sleep(500 * attempt);
      try {
        const res = await fetchImpl(url, {
          headers: { "user-agent": USER_AGENT, accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status === 429 || res.status >= 500) {
          await res.body?.cancel().catch(() => undefined);
          lastError = new Error(`FRED HTTP ${res.status} for ${seriesId}`);
          continue;
        }
        if (!res.ok) {
          throw new Error(`FRED HTTP ${res.status} for ${seriesId}`);
        }
        const json = await res.json();
        const parsed = parseFredObservations(json);
        return parsed
          .map((o) => [o.date, o.value] as FredObsPoint)
          .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      } catch (error) {
        lastError = error;
        const msg = error instanceof Error ? error.message : String(error);
        if (/FRED HTTP 4\d\d/.test(msg) && !/429/.test(msg)) break;
      }
    }
    throw new Error(redact(lastError instanceof Error ? lastError.message : String(lastError)));
  };

  // Serialize real FRED calls to respect pacing; bypass queue for custom test fetchImpl
  if (options?.fetchImpl) return run();
  const next = fredQueue.then(run, run);
  fredQueue = next.catch(() => undefined);
  return next;
}

// ---- Board Builders -----------------------------------------------------------------------------

export interface FredFetchOptions {
  fetchImpl?: typeof fetch;
  nowMs?: number;
  paceMs?: number;
}

export async function fetchHousingBoard(
  config: Pick<AppConfig, "fredApiKey">,
  options?: FredFetchOptions,
): Promise<{ payload: HousingBoardPayload; sig: string }> {
  if (!config.fredApiKey) throw new Error("FRED_API_KEY not set");
  const nowMs = options?.nowMs ?? Date.now();
  const series: Record<string, HousingSeriesPayload> = {};
  const missing: string[] = [];

  for (const def of HOUSING_SERIES) {
    try {
      const obs = await fetchFredSeriesObservations(def.sid, def.start, config.fredApiKey, {
        fetchImpl: options?.fetchImpl,
        paceMs: options?.paceMs,
      });
      if (!obs.length) {
        missing.push(def.sid);
        continue;
      }
      const stale = housingStaleAge(def, obs[obs.length - 1][0], nowMs);
      if (stale) {
        missing.push(`${def.sid} (no print in ${stale}d — discontinued or dropped by FRED)`);
        continue;
      }
      series[def.k] = dressHousingSeries(def, obs);
    } catch (error) {
      missing.push(`${def.sid} (${redact(error instanceof Error ? error.message : String(error))})`);
    }
  }

  if (!Object.keys(series).length) {
    throw new Error(`FRED housing unreachable: ${missing.join(", ")}`);
  }

  const sig = Object.keys(series)
    .sort()
    .map((k) => `${k}:${series[k].last.d}:${series[k].last.v}:${series[k].n}`)
    .join(",");

  return { payload: { series, missing }, sig };
}

export async function fetchLiquidityBoard(
  config: Pick<AppConfig, "fredApiKey">,
  options?: FredFetchOptions,
): Promise<{ payload: LiquidityBoardPayload; sig: string }> {
  if (!config.fredApiKey) throw new Error("FRED_API_KEY not set");
  const raw: Record<string, FredObsPoint[]> = {};
  const levels: Record<string, LiquidityLevelPayload> = {};
  const missing: string[] = [];

  for (const def of LIQ_SERIES) {
    try {
      const obs = await fetchFredSeriesObservations(def.sid, def.start, config.fredApiKey, {
        fetchImpl: options?.fetchImpl,
        paceMs: options?.paceMs,
      });
      if (!obs.length) {
        missing.push(def.sid);
        continue;
      }
      const scaled: FredObsPoint[] = obs.map((o) => [o[0], o[1] * def.scale]);
      raw[def.k] = scaled;
      const L = scaled[scaled.length - 1];
      const P = scaled.length > 1 ? scaled[scaled.length - 2] : null;
      const dp = def.unit === "%" ? 2 : 1;
      levels[def.k] = {
        sid: def.sid,
        title: def.title,
        unit: def.unit,
        freq: def.freq,
        d: L[0],
        v: +L[1].toFixed(dp),
        chg: P ? +(L[1] - P[1]).toFixed(dp) : null,
        obs: def.k === "gdp" ? undefined : scaled.map((p) => [p[0], +p[1].toFixed(dp)]),
      };
    } catch (error) {
      missing.push(`${def.sid} (${redact(error instanceof Error ? error.message : String(error))})`);
    }
  }

  if (!raw.assets?.length || !raw.tga?.length) {
    throw new Error(`FRED liquidity core series absent: ${missing.join(", ")}`);
  }

  const derived = buildLiquidityDerived(raw);
  const sig =
    (derived ? `${derived.last.d}:${derived.last.v}:${derived.net.length}` : "") +
    "|" +
    Object.keys(levels)
      .sort()
      .map((k) => `${k}:${levels[k].d}:${levels[k].v}`)
      .join(",");

  return { payload: { levels, derived, missing }, sig };
}

export async function fetchVixBoard(
  config: Pick<AppConfig, "fredApiKey">,
  options?: FredFetchOptions,
): Promise<{ payload: VixBoardPayload; sig: string }> {
  if (!config.fredApiKey) throw new Error("FRED_API_KEY not set");
  const raw = await fetchFredSeriesObservations("VIXCLS", VIX_START_DATE, config.fredApiKey, {
    fetchImpl: options?.fetchImpl,
    paceMs: options?.paceMs,
  });
  const byDay = new Map<string, number>();
  for (const [d, v] of raw) {
    if (Number.isFinite(v) && v >= 1 && v <= 200) {
      byDay.set(d, +v.toFixed(2));
    }
  }
  const obs: FredObsPoint[] = [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (!obs.length) throw new Error("FRED VIXCLS returned no valid observations");
  const lastPt = obs[obs.length - 1];
  const payload: VixBoardPayload = {
    sid: "VIXCLS",
    title: "CBOE Volatility Index (VIX) close",
    unit: "index",
    src: "CBOE via FRED",
    n: obs.length,
    last: { d: lastPt[0], v: lastPt[1] },
    obs,
  };
  const sig = `VIXCLS:${lastPt[0]}:${lastPt[1]}:${obs.length}`;
  return { payload, sig };
}

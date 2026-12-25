import type { AppConfig } from "./config.js";

export type MacroLaneStatus = "ok" | "degraded" | "down" | "paused" | "unknown";

export interface MacroLaneCheck {
  lane: "funds" | "insiders" | "congress" | "roster" | "webhooks";
  label: string;
  status: MacroLaneStatus;
  ingest_on: boolean | null;
  summary: string;
  detail: string | null;
  last_sync_at: string | null;
  db_bytes: number | null;
  error: string | null;
}

export interface MacroMonitorIssue {
  key: string;
  severity: "warning" | "critical";
  lane: string;
  message: string;
  consecutive: number;
}

export interface MacroMonitorSnapshot {
  configured: boolean;
  url: string | null;
  status: "ok" | "degraded" | "down" | "unknown" | "unconfigured";
  checked_at: string | null;
  latency_ms: number | null;
  http_status: number | null;
  error: string | null;
  consecutive_failures: number;
  version: string | null;
  uptime_seconds: number | null;
  rss_mb: number | null;
  ingest_enabled: boolean | null;
  lanes: MacroLaneCheck[];
  issues: MacroMonitorIssue[];
}

interface RawMacroHealth {
  ok?: boolean;
  status?: string;
  version?: string;
  uptimeSec?: number;
  rssMb?: number;
  ingest?: { enabled?: boolean; whale?: boolean; insiders?: boolean; congress?: boolean };
  roster?: { count?: number; source?: string; updatedAt?: number | null; lastError?: string | null };
  webhooks?: { configured?: boolean; signed?: boolean };
  whale?: { watchedFunds?: number; quarters?: string[]; windowState?: string; busy?: boolean };
  insiders?: { ready?: boolean; done?: number; queued?: number; tx?: number; names?: number; busy?: boolean };
  congress?: {
    ready?: boolean;
    filings?: number;
    ptr?: number;
    tx?: number;
    ocr?: number;
    lastSync?: number | null;
    senateLastSync?: number | null;
    busy?: boolean;
  };
  db?: { files?: Record<string, { exists?: boolean; bytes?: number; ok?: boolean }> };
}

const HOUSE_STALE_MS = 36 * 60 * 60_000;
const SENATE_STALE_MS = 24 * 60 * 60_000;
const INSIDERS_QUEUE_WARN = 300;
const PROBE_TIMEOUT_MS = 8_000;

let latestSnapshot: MacroMonitorSnapshot | null = null;
const issueStreaks = new Map<string, number>();

function toIso(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toISOString();
}

function fmtBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "—";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
  return `${bytes} B`;
}

function bumpStreak(key: string): number {
  const next = (issueStreaks.get(key) ?? 0) + 1;
  issueStreaks.set(key, next);
  return next;
}

function pruneStreaks(activeKeys: Set<string>): void {
  for (const k of [...issueStreaks.keys()]) {
    if (!activeKeys.has(k)) issueStreaks.delete(k);
  }
}

export function evaluateMacroHealthPayload(
  url: string,
  raw: RawMacroHealth,
  meta: { checkedAt: string; latencyMs: number; httpStatus: number; nowMs?: number },
): MacroMonitorSnapshot {
  const nowMs = meta.nowMs ?? Date.now();
  const files = raw.db?.files ?? {};
  const ingest = raw.ingest ?? {};
  const whale = raw.whale ?? {};
  const ins = raw.insiders ?? {};
  const cong = raw.congress ?? {};
  const roster = raw.roster ?? {};
  const hooks = raw.webhooks ?? {};

  const issues: MacroMonitorIssue[] = [];
  const activeKeys = new Set<string>();
  const addIssue = (key: string, severity: "warning" | "critical", lane: string, message: string) => {
    activeKeys.add(key);
    issues.push({ key, severity, lane, message, consecutive: bumpStreak(key) });
  };

  // 1. 13F Funds (Whales)
  const whaleDbOk = files["whale13f.db"]?.exists && files["whale13f.db"]?.ok !== false;
  const whaleJsonOk = files["whale.json"]?.exists && files["whale.json"]?.ok !== false;
  const whaleBytes = (files["whale13f.db"]?.bytes ?? 0) + (files["whale.json"]?.bytes ?? 0) || null;
  const watchedFunds = whale.watchedFunds ?? 0;
  const quarters = Array.isArray(whale.quarters) ? whale.quarters : [];
  let fundsStatus: MacroLaneStatus = "ok";
  let fundsErr: string | null = null;
  if (!whaleDbOk || !whaleJsonOk) {
    fundsStatus = "degraded";
    fundsErr = !whaleDbOk ? "whale13f.db missing or unhealthy" : "whale.json missing or unhealthy";
    addIssue("macro_service:funds", "warning", "funds", `macro.ts9.tools 13F Funds: ${fundsErr}`);
  } else if (watchedFunds === 0) {
    fundsStatus = "degraded";
    fundsErr = "0 watched funds loaded";
    addIssue("macro_service:funds", "warning", "funds", "macro.ts9.tools 13F Funds has 0 watched funds.");
  } else if (!ingest.whale) {
    fundsStatus = "paused";
    fundsErr = "poller paused (INGEST_WHALE=0)";
    addIssue("macro_service:funds_paused", "warning", "funds", "macro.ts9.tools 13F Funds poller is paused.");
  }

  // 2. Insiders (Form 4)
  const insDbOk = Boolean(ins.ready) && files["insiders.db"]?.ok !== false;
  const insQueued = ins.queued ?? 0;
  const insTx = ins.tx ?? 0;
  const insDone = ins.done ?? 0;
  let insStatus: MacroLaneStatus = "ok";
  let insErr: string | null = null;
  if (!insDbOk) {
    insStatus = "down";
    insErr = "insiders.db not ready";
    addIssue("macro_service:insiders", "critical", "insiders", "macro.ts9.tools Insiders DB is not ready.");
  } else if (insQueued > INSIDERS_QUEUE_WARN) {
    insStatus = "degraded";
    insErr = `parse backlog (${insQueued} queued)`;
    addIssue(
      "macro_service:insiders_backlog",
      "warning",
      "insiders",
      `macro.ts9.tools Insiders parse queue is backed up (${insQueued} filings queued).`,
    );
  } else if (!ingest.insiders) {
    insStatus = "paused";
    insErr = "poller paused (INGEST_INSIDERS=0)";
    addIssue("macro_service:insiders_paused", "warning", "insiders", "macro.ts9.tools Insiders poller is paused.");
  }

  // 3. Congress (House + Senate PTRs)
  const congDbOk = Boolean(cong.ready) && files["congress.db"]?.ok !== false;
  const houseSyncMs = typeof cong.lastSync === "number" ? cong.lastSync : null;
  const senateSyncMs = typeof cong.senateLastSync === "number" ? cong.senateLastSync : null;
  const latestCongMs =
    houseSyncMs && senateSyncMs ? Math.max(houseSyncMs, senateSyncMs) : (houseSyncMs ?? senateSyncMs);
  let congStatus: MacroLaneStatus = "ok";
  let congErr: string | null = null;
  if (!congDbOk) {
    congStatus = "down";
    congErr = "congress.db not ready";
    addIssue("macro_service:congress", "critical", "congress", "macro.ts9.tools Congress DB is not ready.");
  } else if (!ingest.congress) {
    congStatus = "paused";
    congErr = "poller paused (INGEST_CONGRESS=0)";
    addIssue("macro_service:congress_paused", "warning", "congress", "macro.ts9.tools Congress poller is paused.");
  } else {
    const staleReasons: string[] = [];
    if (houseSyncMs && nowMs - houseSyncMs > HOUSE_STALE_MS) {
      staleReasons.push(`House sync ${Math.round((nowMs - houseSyncMs) / 3_600_000)}h old`);
    }
    if (senateSyncMs && nowMs - senateSyncMs > SENATE_STALE_MS) {
      staleReasons.push(`Senate sync ${Math.round((nowMs - senateSyncMs) / 3_600_000)}h old`);
    }
    if (staleReasons.length > 0) {
      congStatus = "degraded";
      congErr = staleReasons.join(" · ");
      addIssue(
        "macro_service:congress_stale",
        "warning",
        "congress",
        `macro.ts9.tools Congress sync stale (${congErr}).`,
      );
    }
  }

  // 4. Equity Roster Sync
  const rosterCount = roster.count ?? 0;
  let rosterStatus: MacroLaneStatus = "ok";
  let rosterErr: string | null = null;
  if (roster.lastError) {
    rosterStatus = "degraded";
    rosterErr = String(roster.lastError);
    addIssue(
      "macro_service:roster",
      "warning",
      "roster",
      `macro.ts9.tools equity roster sync failed: ${rosterErr}`,
    );
  } else if (rosterCount === 0) {
    rosterStatus = "degraded";
    rosterErr = "0 equities loaded";
    addIssue("macro_service:roster", "warning", "roster", "macro.ts9.tools has 0 equities in roster cache.");
  }

  // 5. Signed Webhooks
  const hooksOk = Boolean(hooks.configured && hooks.signed);
  let hooksStatus: MacroLaneStatus = hooksOk ? "ok" : "degraded";
  let hooksErr: string | null = null;
  if (!hooksOk) {
    hooksErr = !hooks.configured ? "WEBHOOK_URL not configured" : "webhook secret missing (unsigned)";
    addIssue("macro_service:webhooks", "warning", "webhooks", `macro.ts9.tools webhooks: ${hooksErr}`);
  }

  let remoteUnhealthyStreak = 0;
  if (raw.ok === false) {
    addIssue("macro_service:unhealthy", "critical", "macro_service", "macro.ts9.tools /health reported ok:false.");
    remoteUnhealthyStreak = issueStreaks.get("macro_service:unhealthy") ?? 1;
  }

  pruneStreaks(activeKeys);

  const lanes: MacroLaneCheck[] = [
    {
      lane: "funds",
      label: "13F Funds (Whales)",
      status: fundsStatus,
      ingest_on: Boolean(ingest.whale),
      summary: `${watchedFunds} funds · ${quarters.join(", ") || "no quarters"}`,
      detail: `window ${whale.windowState ?? "—"} · ${fmtBytes(whaleBytes)}`,
      last_sync_at: null,
      db_bytes: whaleBytes,
      error: fundsErr,
    },
    {
      lane: "insiders",
      label: "Insiders (Form 4)",
      status: insStatus,
      ingest_on: Boolean(ingest.insiders),
      summary: `${insTx.toLocaleString()} tx · ${insDone.toLocaleString()} filings`,
      detail: `${insQueued} queued · ${ins.names ?? 0} names · ${fmtBytes(files["insiders.db"]?.bytes)}`,
      last_sync_at: null,
      db_bytes: files["insiders.db"]?.bytes ?? null,
      error: insErr,
    },
    {
      lane: "congress",
      label: "Congress (House + Senate)",
      status: congStatus,
      ingest_on: Boolean(ingest.congress),
      summary: `${(cong.tx ?? 0).toLocaleString()} tx · ${(cong.ptr ?? 0).toLocaleString()} PTRs`,
      detail: `${(cong.filings ?? 0).toLocaleString()} filings · ${cong.ocr ?? 0} OCR · ${fmtBytes(files["congress.db"]?.bytes)}`,
      last_sync_at: toIso(latestCongMs),
      db_bytes: files["congress.db"]?.bytes ?? null,
      error: congErr,
    },
    {
      lane: "roster",
      label: "Equity Roster Sync",
      status: rosterStatus,
      ingest_on: null,
      summary: `${rosterCount} equities (${roster.source ?? "unknown"})`,
      detail: rosterErr ?? "synced from terminal.ts9.tools",
      last_sync_at: toIso(roster.updatedAt),
      db_bytes: null,
      error: rosterErr,
    },
    {
      lane: "webhooks",
      label: "Signed Alert Webhooks",
      status: hooksStatus,
      ingest_on: null,
      summary: hooksOk ? "HMAC-SHA256 active" : "not configured",
      detail: hooksErr ?? "pushes 13F / Congress / Cluster alerts",
      last_sync_at: null,
      db_bytes: null,
      error: hooksErr,
    },
  ];

  const hasDown = !raw.ok || lanes.some((l) => l.status === "down");
  const hasDegraded = lanes.some((l) => l.status === "degraded" || l.status === "paused");
  const overall: MacroMonitorSnapshot["status"] = hasDown ? "down" : hasDegraded ? "degraded" : "ok";

  return {
    configured: true,
    url,
    status: overall,
    checked_at: meta.checkedAt,
    latency_ms: meta.latencyMs,
    http_status: meta.httpStatus,
    error: raw.ok === false ? "remote health returned ok:false" : null,
    consecutive_failures: remoteUnhealthyStreak,
    version: raw.version ?? null,
    uptime_seconds: typeof raw.uptimeSec === "number" ? raw.uptimeSec : null,
    rss_mb: typeof raw.rssMb === "number" ? raw.rssMb : null,
    ingest_enabled: Boolean(ingest.enabled),
    lanes,
    issues,
  };
}

export async function pollMacroMonitor(
  config: Pick<AppConfig, "macroFilingsUrl">,
  options?: { fetchImpl?: typeof fetch; nowMs?: number },
): Promise<MacroMonitorSnapshot> {
  const url = (config.macroFilingsUrl?.trim() ?? "").replace(/\/+$/, "");
  if (!url) {
    issueStreaks.clear();
    latestSnapshot = {
      configured: false,
      url: null,
      status: "unconfigured",
      checked_at: null,
      latency_ms: null,
      http_status: null,
      error: null,
      consecutive_failures: 0,
      version: null,
      uptime_seconds: null,
      rss_mb: null,
      ingest_enabled: null,
      lanes: [],
      issues: [],
    };
    return latestSnapshot;
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const startedAt = Date.now();
  const checkedAt = new Date(options?.nowMs ?? startedAt).toISOString();

  try {
    const res = await fetchImpl(`${url}/health`, {
      headers: { accept: "application/json", "user-agent": "us-macro-feed-monitor/1.0" },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return recordDown(url, `HTTP ${res.status}`, checkedAt, latencyMs, res.status);
    }
    const raw = (await res.json()) as RawMacroHealth;
    latestSnapshot = evaluateMacroHealthPayload(url, raw, {
      checkedAt,
      latencyMs,
      httpStatus: res.status,
      nowMs: options?.nowMs,
    });
    return latestSnapshot;
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    const msg = error instanceof Error ? error.message : String(error);
    return recordDown(url, msg, checkedAt, latencyMs, null);
  }
}

function recordDown(
  url: string,
  message: string,
  checkedAt: string,
  latencyMs: number,
  httpStatus: number | null,
): MacroMonitorSnapshot {
  const downKey = "macro_service:down";
  const streak = bumpStreak(downKey);
  pruneStreaks(new Set([downKey]));
  const prevLanes = latestSnapshot?.lanes ?? [];
  latestSnapshot = {
    configured: true,
    url,
    status: "down",
    checked_at: checkedAt,
    latency_ms: latencyMs,
    http_status: httpStatus,
    error: message,
    consecutive_failures: streak,
    version: latestSnapshot?.version ?? null,
    uptime_seconds: null,
    rss_mb: null,
    ingest_enabled: null,
    lanes: prevLanes.map((l) => ({ ...l, status: "down" as const, error: `service unreachable (${message})` })),
    issues: [
      {
        key: downKey,
        severity: "critical",
        lane: "macro_service",
        message: `macro.ts9.tools health check failed (${streak}x): ${message}`,
        consecutive: streak,
      },
    ],
  };
  return latestSnapshot;
}

export function getMacroMonitorSnapshot(config?: Pick<AppConfig, "macroFilingsUrl">): MacroMonitorSnapshot {
  const url = (config?.macroFilingsUrl?.trim() ?? latestSnapshot?.url ?? "").replace(/\/+$/, "");
  if (!url) {
    return {
      configured: false,
      url: null,
      status: "unconfigured",
      checked_at: null,
      latency_ms: null,
      http_status: null,
      error: null,
      consecutive_failures: 0,
      version: null,
      uptime_seconds: null,
      rss_mb: null,
      ingest_enabled: null,
      lanes: [],
      issues: [],
    };
  }
  if (latestSnapshot && latestSnapshot.url === url) return latestSnapshot;
  return {
    configured: true,
    url,
    status: "unknown",
    checked_at: null,
    latency_ms: null,
    http_status: null,
    error: null,
    consecutive_failures: 0,
    version: null,
    uptime_seconds: null,
    rss_mb: null,
    ingest_enabled: null,
    lanes: [],
    issues: [],
  };
}

export function resetMacroMonitorState(): void {
  latestSnapshot = null;
  issueStreaks.clear();
}

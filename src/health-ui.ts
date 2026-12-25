export const HEALTH_DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>US Macro Feed — System Health</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2358a6ff' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='22 12 18 12 15 21 9 3 6 12 2 12'/%3E%3C/svg%3E" />
<style>
  :root {
    --bg: #0b0e14;
    --panel: #121722;
    --panel-alt: #161c29;
    --border: #1f2736;
    --border-strong: #2b364a;
    --text: #e6edf3;
    --muted: #8b949e;
    --accent: #58a6ff;
    --accent-soft: rgba(88, 166, 255, 0.12);
    --green: #3fb950;
    --green-soft: rgba(63, 185, 80, 0.12);
    --amber: #d29922;
    --amber-soft: rgba(210, 153, 34, 0.14);
    --red: #f85149;
    --red-soft: rgba(248, 81, 73, 0.13);
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, Helvetica, Arial, sans-serif;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
  }
  * { box-sizing: border-box; }
  ::selection { background: rgba(88, 166, 255, 0.28); color: var(--text); }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-track { background: var(--bg); }
  ::-webkit-scrollbar-thumb { background: var(--border-strong); border-radius: 4px; }
  ::-webkit-scrollbar-thumb:hover { background: #3b4860; }

  body {
    margin: 0;
    font-family: var(--sans);
    background: var(--bg);
    color: var(--text);
    font-size: 13px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }

  a { color: var(--accent); text-decoration: none; text-underline-offset: 3px; }
  a:hover { text-decoration: underline; }

  :focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  /* Top Navigation Bar */
  header.topbar {
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 20px;
    background: rgba(18, 23, 34, 0.94);
    backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--border);
  }
  .topbar-left {
    display: flex;
    align-items: center;
    gap: 18px;
    flex-wrap: wrap;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-weight: 700;
    font-size: 14px;
    letter-spacing: -0.01em;
    color: var(--text);
  }
  nav.tabs {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: var(--bg);
    padding: 3px;
    border-radius: 7px;
    border: 1px solid var(--border);
  }
  nav.tabs a {
    padding: 4px 10px;
    border-radius: 5px;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
    text-decoration: none;
    transition: background 120ms ease, color 120ms ease;
  }
  nav.tabs a:hover { color: var(--text); background: var(--panel); text-decoration: none; }
  nav.tabs a.active { color: var(--text); background: var(--panel-alt); border: 1px solid var(--border-strong); }

  .topbar-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  input[type="password"], input[type="text"] {
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border-strong);
    padding: 5px 10px;
    border-radius: 6px;
    font-family: var(--mono);
    font-size: 12px;
    width: 190px;
    caret-color: var(--accent);
  }
  input::placeholder { color: var(--muted); font-family: var(--sans); }

  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    background: var(--panel-alt);
    color: var(--text);
    border: 1px solid var(--border-strong);
    padding: 5px 11px;
    border-radius: 6px;
    font-family: var(--sans);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background 120ms ease, border-color 120ms ease, opacity 120ms ease;
  }
  button:hover:not(:disabled) { background: #1e2636; border-color: #3d4b66; }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  button.primary { background: var(--accent); color: #0b0e14; border-color: var(--accent); }
  button.primary:hover:not(:disabled) { background: #79b8ff; border-color: #79b8ff; }
  button.small { padding: 3px 8px; font-size: 11px; border-radius: 5px; }
  button.toggle-on { background: var(--green-soft); color: var(--green); border-color: rgba(63, 185, 80, 0.35); }

  /* Main Container */
  main {
    max-width: 1440px;
    margin: 0 auto;
    padding: 18px 20px 40px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  /* Overall Status Banner */
  .status-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 16px 20px;
    border-radius: 10px;
    background: var(--panel);
    border: 1px solid var(--border);
  }
  .status-banner.healthy { border-color: rgba(63, 185, 80, 0.4); background: linear-gradient(180deg, rgba(63, 185, 80, 0.07), var(--panel)); }
  .status-banner.degraded { border-color: rgba(210, 153, 34, 0.45); background: linear-gradient(180deg, rgba(210, 153, 34, 0.08), var(--panel)); }
  .status-banner.unhealthy { border-color: rgba(248, 81, 73, 0.5); background: linear-gradient(180deg, rgba(248, 81, 73, 0.1), var(--panel)); }

  .status-headline {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .status-icon {
    width: 36px;
    height: 36px;
    border-radius: 9px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .status-banner.healthy .status-icon { background: var(--green-soft); color: var(--green); }
  .status-banner.degraded .status-icon { background: var(--amber-soft); color: var(--amber); }
  .status-banner.unhealthy .status-icon { background: var(--red-soft); color: var(--red); }

  .status-title {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
    letter-spacing: -0.015em;
  }
  .status-sub {
    margin: 2px 0 0;
    color: var(--muted);
    font-size: 12.5px;
  }

  .telemetry-strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 20px;
  }
  .stat-cell {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .stat-label {
    font-size: 11px;
    color: var(--muted);
    font-weight: 500;
  }
  .stat-val {
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
    font-size: 13px;
    font-weight: 600;
    color: var(--text);
  }

  /* Panels & Grid */
  .grid-main {
    display: grid;
    grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
    gap: 16px;
    align-items: start;
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }
  @media (max-width: 1080px) {
    .grid-main { grid-template-columns: 1fr; }
  }

  .panel {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
  }
  .panel-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    background: rgba(255, 255, 255, 0.01);
  }
  .panel-title {
    margin: 0;
    font-size: 13.5px;
    font-weight: 650;
    color: var(--text);
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .panel-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .panel-body { padding: 12px 16px; }
  .panel-body.flush { padding: 0; }

  /* Filter Pills */
  .filters {
    display: inline-flex;
    gap: 4px;
    background: var(--bg);
    padding: 2px;
    border-radius: 6px;
    border: 1px solid var(--border);
  }
  .filter-btn {
    background: transparent;
    border: none;
    color: var(--muted);
    padding: 3px 9px;
    font-size: 11.5px;
    font-weight: 500;
    border-radius: 4px;
  }
  .filter-btn:hover { color: var(--text); background: var(--panel); }
  .filter-btn.active { color: var(--text); background: var(--panel-alt); }

  /* Badges */
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    border: 1px solid transparent;
  }
  .badge .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
  }
  .badge.ok { color: var(--green); background: var(--green-soft); border-color: rgba(63, 185, 80, 0.25); }
  .badge.warn { color: var(--amber); background: var(--amber-soft); border-color: rgba(210, 153, 34, 0.28); }
  .badge.err { color: var(--red); background: var(--red-soft); border-color: rgba(248, 81, 73, 0.3); }
  .badge.info { color: var(--accent); background: var(--accent-soft); border-color: rgba(88, 166, 255, 0.28); }
  .badge.neutral { color: var(--muted); background: rgba(139, 148, 158, 0.1); border-color: var(--border); }

  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
  }
  .pulse { animation: pulse 1.4s ease-in-out infinite; }

  /* Issues List */
  #issues-body { max-height: 260px; overflow-y: auto; }
  .issue-row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--border);
  }
  .issue-row:last-child { border-bottom: none; }
  .issue-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
  .issue-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .issue-area { font-family: var(--mono); font-size: 11.5px; font-weight: 600; color: var(--text); }
  .issue-msg { font-size: 12.5px; color: var(--text); word-break: break-word; }
  .issue-action { font-size: 12px; color: var(--muted); }
  .issue-meta { font-family: var(--mono); font-size: 11px; color: var(--muted); white-space: nowrap; }

  .empty-ok {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 16px;
    color: var(--green);
    font-size: 12.5px;
    font-weight: 500;
  }

  /* Tables */
  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; }
  th, td {
    text-align: left;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }
  tbody tr:last-child td { border-bottom: none; }
  tbody tr:hover { background: rgba(255, 255, 255, 0.02); }
  th {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    background: rgba(11, 14, 20, 0.45);
    white-space: nowrap;
  }
  .mono { font-family: var(--mono); font-variant-numeric: tabular-nums; font-size: 12px; }
  .num { text-align: right; font-family: var(--mono); font-variant-numeric: tabular-nums; font-size: 12px; }
  .muted { color: var(--muted); }
  .text-ok { color: var(--green); }
  .text-warn { color: var(--amber); }
  .text-err { color: var(--red); }

  /* Key-Value Grid */
  .kv-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px 16px;
  }
  @media (max-width: 560px) { .kv-grid { grid-template-columns: 1fr; } }
  .kv-item { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .kv-k { font-size: 11px; color: var(--muted); }
  .kv-v { font-family: var(--mono); font-size: 12px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* Lag bar */
  .lag-cell { display: inline-flex; align-items: center; gap: 8px; justify-content: flex-end; }
  .lag-bar-track { width: 54px; height: 5px; background: var(--border); border-radius: 3px; overflow: hidden; }
  .lag-bar-fill { height: 100%; border-radius: 3px; }

  /* Webhook summary bar */
  .wh-summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 16px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--border);
    background: rgba(11, 14, 20, 0.3);
  }
  .unlock-hint {
    padding: 18px 16px;
    color: var(--muted);
    font-size: 12.5px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  /* Inline toast */
  #toast {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 50;
    max-width: 380px;
    padding: 10px 14px;
    border-radius: 8px;
    background: var(--panel-alt);
    border: 1px solid var(--border-strong);
    color: var(--text);
    font-size: 12.5px;
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
    opacity: 0;
    transform: translateY(8px);
    pointer-events: none;
    transition: opacity 160ms ease, transform 160ms ease;
  }
  #toast.show { opacity: 1; transform: translateY(0); pointer-events: auto; }
  #toast.ok { border-color: rgba(63, 185, 80, 0.5); }
  #toast.err { border-color: rgba(248, 81, 73, 0.5); }
</style>
</head>
<body>

<header class="topbar">
  <div class="topbar-left">
    <span class="brand">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color:var(--accent)">
        <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline>
      </svg>
      US Macro Feed
    </span>
    <nav class="tabs" aria-label="Primary">
      <a href="/status" class="active">Health</a>
      <a href="/dashboard">Live Terminal</a>
      <a href="/health" target="_blank" rel="noopener">Raw JSON</a>
    </nav>
  </div>

  <div class="topbar-right">
    <span id="last-checked" class="mono muted" title="Last health poll">checking...</span>
    <button id="auto-btn" class="toggle-on" title="Toggle 10s auto-refresh">Auto 10s</button>
    <button id="refresh-btn">Refresh</button>
    <input id="api-key" type="password" placeholder="API key (unlock actions)" autocomplete="off" aria-label="MACRO_API_KEY" />
    <button id="unlock-btn" class="primary">Unlock</button>
  </div>
</header>

<main>
  <!-- Overall Health Banner -->
  <section id="status-banner" class="status-banner">
    <div class="status-headline">
      <div id="status-icon" class="status-icon">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <polyline points="12 6 12 12 16 14"></polyline>
        </svg>
      </div>
      <div>
        <h1 id="status-title" class="status-title">Checking system health...</h1>
        <p id="status-sub" class="status-sub">Fetching live diagnostics from /health</p>
      </div>
    </div>
    <div class="telemetry-strip">
      <div class="stat-cell">
        <span class="stat-label">Uptime</span>
        <span id="stat-uptime" class="stat-val">—</span>
      </div>
      <div class="stat-cell">
        <span class="stat-label">Database</span>
        <span id="stat-db" class="stat-val">—</span>
      </div>
      <div class="stat-cell">
        <span class="stat-label">Active Snipers</span>
        <span id="stat-snipers" class="stat-val">—</span>
      </div>
      <div class="stat-cell">
        <span class="stat-label">SSE Clients</span>
        <span id="stat-sse" class="stat-val">—</span>
      </div>
      <div class="stat-cell">
        <span class="stat-label">Memory (RSS)</span>
        <span id="stat-mem" class="stat-val">—</span>
      </div>
    </div>
  </section>

  <!-- Active Issues & Ingest Errors -->
  <section class="panel" aria-label="Active Issues">
    <div class="panel-head">
      <h2 class="panel-title">
        Active Issues &amp; Ingest Errors
        <span id="issues-count" class="badge neutral">0</span>
      </h2>
      <span id="api-lock-badge" class="badge neutral">Checking API lock...</span>
    </div>
    <div id="issues-body" class="panel-body flush">
      <div class="panel-body muted">Loading diagnostics...</div>
    </div>
  </section>

  <!-- Main Two-Column Grid -->
  <div class="grid-main">
    <!-- Left Column: Release Pipeline + Capture Latency -->
    <div class="stack">
      <section class="panel" aria-label="Release Pipeline">
        <div class="panel-head">
          <h2 class="panel-title">Release Pipeline &amp; Freshness</h2>
          <div class="panel-actions">
            <div class="filters" role="group" aria-label="Filter releases">
              <button class="filter-btn active" data-rel-filter="all">All</button>
              <button class="filter-btn" data-rel-filter="error">Errors</button>
              <button class="filter-btn" data-rel-filter="sniper">Sniping</button>
              <button class="filter-btn" data-rel-filter="seed">Seeded</button>
            </div>
            <button id="poll-speeches-btn" class="small" title="Poll Federal Reserve speeches RSS now">Poll Speeches</button>
          </div>
        </div>
        <div class="panel-body flush table-wrap">
          <table>
            <thead>
              <tr>
                <th>Release</th>
                <th>Period</th>
                <th>Source</th>
                <th>Captured</th>
                <th class="num">Lag</th>
                <th>Status</th>
                <th style="text-align:right;">Action</th>
              </tr>
            </thead>
            <tbody id="releases-body">
              <tr><td colspan="7" class="muted">Loading releases...</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="panel" aria-label="FRED Macro Boards">
        <div class="panel-head">
          <h2 class="panel-title">FRED Macro Boards</h2>
          <span id="fred-boards-summary" class="muted" style="font-size:11.5px;">Housing · Liquidity · VIXCLS</span>
        </div>
        <div class="panel-body flush table-wrap">
          <table>
            <thead>
              <tr>
                <th>Board</th>
                <th>Endpoint</th>
                <th>Data As Of</th>
                <th>Last Poll</th>
                <th>Status</th>
                <th style="text-align:right;">Action</th>
              </tr>
            </thead>
            <tbody id="fred-boards-body">
              <tr><td colspan="6" class="muted">Loading FRED boards...</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section id="macro-svc-panel" class="panel" aria-label="Corporate Filings Service Monitor">
        <div class="panel-head">
          <h2 class="panel-title">
            Corporate Filings Service
            <a id="macro-svc-link" href="https://macro.ts9.tools/status" target="_blank" rel="noopener" class="mono" style="font-size:11.5px;font-weight:500;">macro.ts9.tools</a>
            <span id="macro-svc-badge" class="badge neutral">checking</span>
          </h2>
          <div class="panel-actions">
            <span id="macro-svc-meta" class="mono muted" style="font-size:11.5px;">—</span>
            <button id="macro-svc-check-btn" class="small" title="Probe macro.ts9.tools/health now">Check Now</button>
          </div>
        </div>
        <div class="panel-body flush table-wrap">
          <table>
            <thead>
              <tr>
                <th>Lane</th>
                <th>Coverage</th>
                <th>Poller</th>
                <th>Last Sync</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody id="macro-svc-body">
              <tr><td colspan="5" class="muted">Probing macro.ts9.tools...</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="panel" aria-label="Recent Capture Latency">
        <div class="panel-head">
          <h2 class="panel-title">Recent Capture Latency</h2>
          <span class="muted" style="font-size:11.5px;">Scheduled release time vs. capture time</span>
        </div>
        <div class="panel-body flush table-wrap">
          <table>
            <thead>
              <tr>
                <th>Release</th>
                <th>Period</th>
                <th>Source</th>
                <th>Captured (UTC)</th>
                <th class="num">Lag</th>
              </tr>
            </thead>
            <tbody id="latency-body">
              <tr><td colspan="5" class="muted">No live captures recorded yet</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>

    <!-- Right Column: Upstream Sources + Scheduler + Database -->
    <div class="stack">
      <section class="panel" aria-label="Upstream Data Sources">
        <div class="panel-head">
          <h2 class="panel-title">Upstream Data Sources</h2>
          <span id="sources-summary" class="muted" style="font-size:11.5px;">—</span>
        </div>
        <div class="panel-body flush table-wrap">
          <table>
            <thead>
              <tr>
                <th>Source</th>
                <th>Status</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody id="sources-body">
              <tr><td colspan="3" class="muted">Loading sources...</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="panel" aria-label="Scheduler and Runtime">
        <div class="panel-head">
          <h2 class="panel-title">Scheduler &amp; Runtime</h2>
          <span id="sched-badge" class="badge neutral">—</span>
        </div>
        <div class="panel-body">
          <div id="sched-grid" class="kv-grid">
            <div class="kv-item"><span class="kv-k">Status</span><span class="kv-v">Loading...</span></div>
          </div>
        </div>
      </section>

      <section class="panel" aria-label="Database Storage">
        <div class="panel-head">
          <h2 class="panel-title">Database &amp; Storage</h2>
          <span id="db-badge" class="badge neutral">—</span>
        </div>
        <div class="panel-body">
          <div id="db-grid" class="kv-grid">
            <div class="kv-item"><span class="kv-k">Engine</span><span class="kv-v">Loading...</span></div>
          </div>
        </div>
      </section>
    </div>
  </div>

  <!-- Webhook Health & Delivery Inspector -->
  <section class="panel" aria-label="Webhook Deliveries">
    <div class="panel-head">
      <h2 class="panel-title">Webhook Health &amp; Delivery Log</h2>
      <div class="panel-actions">
        <div class="filters" role="group" aria-label="Filter webhook deliveries">
          <button class="filter-btn active" data-wh-filter="all">All</button>
          <button class="filter-btn" data-wh-filter="failed">Failed</button>
          <button class="filter-btn" data-wh-filter="pending">Pending</button>
          <button class="filter-btn" data-wh-filter="delivered">Delivered</button>
        </div>
      </div>
    </div>
    <div id="wh-summary" class="wh-summary">
      <span class="muted">Loading webhook metrics...</span>
    </div>
    <div id="wh-body" class="panel-body flush">
      <div class="unlock-hint">
        <span>Enter <code class="mono">MACRO_API_KEY</code> in the top bar to inspect webhook delivery logs, replay failed deliveries, and trigger manual release polls.</span>
      </div>
    </div>
  </section>
</main>

<div id="toast" role="status" aria-live="polite"></div>

<script>
const $ = (id) => document.getElementById(id);

const SOURCE_META = {
  bls: { label: "BLS (CPI, Jobs, PPI, JOLTS, ECI)", note: { configured: "Authenticated v2 API", degraded: "Set BLS_API_KEY for higher rate limit" } },
  bea: { label: "BEA (PCE, GDP)", note: { configured: "API key set", needs_key: "Set BEA_API_KEY (falls back to FRED)" } },
  census: { label: "Census (Retail Sales)", note: { configured: "API key set", needs_key: "Set CENSUS_API_KEY (falls back to FRED)" } },
  dol: { label: "DOL (Weekly Claims)", note: { live: "Public RSS & XML feed" } },
  fred: { label: "FRED (Prints, Housing, Liquidity, VIX)", note: { configured: "API key set", needs_key: "Set FRED_API_KEY for FRED boards & backups" } },
  fed: { label: "Federal Reserve (FOMC & SEP)", note: { live: "Direct statement & minutes capture" } },
  fed_speeches: { label: "Fed Speeches RSS", note: { live: "Polled every 5 minutes" } },
  ism: { label: "ISM (Manufacturing & Services)", note: { live: "Direct PR Newswire / ISM capture" } },
  nowcast: { label: "Public Nowcasts (Cleveland & Atlanta Fed)", note: { live: "Free consensus fallback" } },
  trading_economics: { label: "Trading Economics (Consensus)", note: { configured: "API key set", off: "Optional — set TRADING_ECONOMICS_API_KEY" } },
};

const FRED_BOARD_META = [
  { key: "housing", label: "Housing & Credit", sub: "7 FRED series · 6h cadence", path: "/housing" },
  { key: "liquidity", label: "Fed H.4.1 Liquidity", sub: "10 FRED series · Thu 16:45 ET + 6h", path: "/liquidity" },
  { key: "vix", label: "CBOE VIX Close (VIXCLS)", sub: "2019–present daily · 6h cadence", path: "/vix" },
];

let apiKey = sessionStorage.getItem("macro_api_key") || "";
let autoRefresh = true;
let relFilter = "all";
let whFilter = "all";
let lastHealth = null;
let toastTimer = null;

if (apiKey) {
  $("api-key").value = apiKey;
  $("unlock-btn").textContent = "Unlocked";
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function showToast(msg, kind = "ok") {
  const el = $("toast");
  el.textContent = msg;
  el.className = "show " + kind;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ""; }, 4000);
}

function fmtUptime(sec) {
  if (sec == null) return "—";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (d > 0) return d + "d " + h + "h " + m + "m";
  if (h > 0) return h + "h " + m + "m";
  if (m > 0) return m + "m " + s + "s";
  return s + "s";
}

function fmtAgo(iso) {
  if (!iso) return "never";
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return diffSec + "s ago";
  const min = Math.floor(diffSec / 60);
  if (min < 60) return min + "m ago";
  const hr = Math.floor(min / 60);
  if (hr < 48) return hr + "h ago";
  return Math.floor(hr / 24) + "d ago";
}

function fmtLag(ms) {
  if (ms == null) return "—";
  if (ms < 1000) return ms + "ms";
  if (ms < 60_000) return (ms / 1000).toFixed(2) + "s";
  return (ms / 60_000).toFixed(1) + "m";
}

function lagClass(ms) {
  if (ms == null) return "muted";
  if (ms <= 2000) return "text-ok";
  if (ms <= 15000) return "text-warn";
  return "text-err";
}

function statusIconSvg(status) {
  if (status === "healthy") {
    return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>';
  }
  if (status === "degraded") {
    return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>';
  }
  return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>';
}

function renderHealth(h) {
  lastHealth = h;
  const status = h.status || (h.ok ? "healthy" : "unhealthy");
  const issues = h.issues || [];

  // Banner
  const banner = $("status-banner");
  banner.className = "status-banner " + status;
  $("status-icon").innerHTML = statusIconSvg(status);
  const titles = {
    healthy: "All Systems Operational",
    degraded: "Degraded Performance",
    unhealthy: "System Unhealthy",
  };
  $("status-title").textContent = titles[status] || "System Status";
  const critCount = issues.filter((i) => i.severity === "critical").length;
  const warnCount = issues.filter((i) => i.severity === "warning").length;
  if (issues.length === 0) {
    $("status-sub").textContent = "Database connected, all sources ready, and zero ingest errors.";
  } else {
    const parts = [];
    if (critCount) parts.push(critCount + " critical");
    if (warnCount) parts.push(warnCount + " warning" + (warnCount > 1 ? "s" : ""));
    const infoCount = issues.length - critCount - warnCount;
    if (infoCount) parts.push(infoCount + " info");
    $("status-sub").textContent = parts.join(" · ") + " — review active issues below.";
  }

  // Telemetry strip
  $("stat-uptime").textContent = fmtUptime(h.uptime_seconds);
  if (h.database?.ok) {
    $("stat-db").innerHTML = '<span class="text-ok">' + esc(h.database.engine) + "</span> " + esc(h.database.ping_ms) + "ms";
  } else {
    $("stat-db").innerHTML = '<span class="text-err">DOWN</span>';
  }
  const snipers = h.scheduler?.active_snipers || [];
  $("stat-snipers").innerHTML = snipers.length
    ? '<span class="text-warn">' + snipers.length + " active</span>"
    : "0 idle";
  $("stat-sse").textContent = String(h.runtime?.sse_clients ?? 0);
  $("stat-mem").textContent = h.runtime?.memory_mb ? h.runtime.memory_mb.rss + " MB" : "—";

  // API lock badge
  const lockBadge = $("api-lock-badge");
  if (h.locked) {
    lockBadge.className = "badge err";
    lockBadge.innerHTML = '<span class="dot"></span>API Locked (MACRO_API_KEY unset)';
  } else {
    lockBadge.className = "badge ok";
    lockBadge.innerHTML = '<span class="dot"></span>API Key Configured';
  }

  // Issues panel
  const countBadge = $("issues-count");
  countBadge.textContent = String(issues.length);
  countBadge.className = "badge " + (critCount > 0 ? "err" : warnCount > 0 ? "warn" : "ok");

  if (issues.length === 0) {
    $("issues-body").innerHTML =
      '<div class="empty-ok">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>' +
        '<span>No active incidents or ingest errors detected.</span>' +
      '</div>';
  } else {
    const errDetails = new Map((h.ingest_error_details || []).map((d) => [d.key, d]));
    $("issues-body").innerHTML = issues.map((issue) => {
      const cls = issue.severity === "critical" ? "err" : issue.severity === "warning" ? "warn" : "info";
      const detail = errDetails.get(issue.area);
      const meta = detail
        ? (detail.count > 1 ? detail.count + "x · " : "") + fmtAgo(detail.at)
        : "";
      return (
        '<div class="issue-row">' +
          '<div class="issue-main">' +
            '<div class="issue-top">' +
              '<span class="badge ' + cls + '"><span class="dot"></span>' + esc(issue.severity.toUpperCase()) + '</span>' +
              '<span class="issue-area">' + esc(issue.area) + '</span>' +
            '</div>' +
            '<div class="issue-msg">' + esc(issue.message) + '</div>' +
            (issue.action ? '<div class="issue-action">' + esc(issue.action) + '</div>' : '') +
          '</div>' +
          (meta ? '<div class="issue-meta" title="' + esc(detail?.at || "") + '">' + esc(meta) + '</div>' : '') +
        '</div>'
      );
    }).join("");
  }

  renderReleases(h);
  renderFredBoards(h);
  renderMacroService(h);
  renderSources(h);
  renderScheduler(h);
  renderDatabase(h);
  renderLatency(h);
  renderWebhookSummary(h);

  $("last-checked").textContent = "checked " + new Date().toTimeString().slice(0, 8);
}

function renderFredBoards(h) {
  const boards = h.fred_boards || {};
  const ready = FRED_BOARD_META.filter((m) => boards[m.key]?.available && !boards[m.key]?.error).length;
  $("fred-boards-summary").textContent = ready + " / " + FRED_BOARD_META.length + " ready";
  const pollDisabled = !apiKey ? ' disabled title="Unlock with MACRO_API_KEY to trigger manual poll"' : "";

  $("fred-boards-body").innerHTML = FRED_BOARD_META.map((m) => {
    const b = boards[m.key] || {};
    let badgeHtml = '<span class="badge neutral"><span class="dot"></span>Not Polled</span>';
    if (b.error) {
      badgeHtml = '<span class="badge err" title="' + esc(b.error) + '"><span class="dot"></span>Error</span>';
    } else if (b.available) {
      badgeHtml = '<span class="badge ok"><span class="dot"></span>OK</span>';
    }
    return (
      "<tr>" +
        "<td><strong>" + esc(m.label) + '</strong> <div class="muted" style="font-size:11px;">' + esc(m.sub) + "</div>" +
          (b.error ? '<div class="text-err" style="font-size:11px;margin-top:2px;">' + esc(b.error) + "</div>" : "") +
        "</td>" +
        '<td class="mono muted">' + esc(m.path) + "</td>" +
        '<td class="mono muted" title="' + esc(b.as_of || "") + '">' + esc(b.as_of ? fmtAgo(b.as_of) : "—") + "</td>" +
        '<td class="mono muted" title="' + esc(b.updated_at || "") + '">' + esc(b.updated_at ? fmtAgo(b.updated_at) : "—") + "</td>" +
        "<td>" + badgeHtml + "</td>" +
        '<td style="text-align:right;"><button class="small fred-poll-btn" data-board="' + esc(m.key) + '"' + pollDisabled + ">Poll</button></td>" +
      "</tr>"
    );
  }).join("");

  document.querySelectorAll(".fred-poll-btn").forEach((btn) => {
    btn.onclick = () => triggerPoll(btn.getAttribute("data-board"), btn);
  });
}

function renderMacroService(h) {
  const m = h.macro_service;
  const panel = $("macro-svc-panel");
  if (!m || !m.configured) {
    panel.style.display = "none";
    return;
  }
  panel.style.display = "";

  const link = $("macro-svc-link");
  if (m.url) {
    const cleanUrl = String(m.url).replace(/\\/+$/, "");
    link.href = cleanUrl + "/status";
    link.textContent = cleanUrl.replace(/^https?:\\/\\//i, "");
  }

  const badge = $("macro-svc-badge");
  const stMap = {
    ok: { cls: "ok", label: "ALL LANES OK" },
    degraded: { cls: "warn", label: "DEGRADED" },
    down: { cls: "err", label: "UNREACHABLE" },
    unknown: { cls: "neutral", label: "PENDING" },
  };
  const st = stMap[m.status] || stMap.unknown;
  badge.className = "badge " + st.cls;
  badge.innerHTML = '<span class="dot"></span>' + st.label;

  const metaParts = [];
  if (m.latency_ms != null) metaParts.push(m.latency_ms + "ms");
  if (m.rss_mb != null) metaParts.push(m.rss_mb + " MB");
  if (m.uptime_seconds != null) metaParts.push("up " + fmtUptime(m.uptime_seconds));
  if (m.checked_at) metaParts.push(fmtAgo(m.checked_at));
  $("macro-svc-meta").textContent = metaParts.join(" · ") || "—";

  const checkBtn = $("macro-svc-check-btn");
  checkBtn.disabled = !apiKey;
  checkBtn.title = apiKey ? "Probe macro.ts9.tools/health now" : "Unlock with MACRO_API_KEY to trigger manual check";
  checkBtn.onclick = () => triggerPoll("macro-service", checkBtn);

  const lanes = m.lanes || [];
  if (!lanes.length) {
    const msg = m.error ? "Unreachable: " + m.error : "Waiting for first health check...";
    $("macro-svc-body").innerHTML =
      '<tr><td colspan="5" class="' + (m.error ? "text-err" : "muted") + '">' + esc(msg) + "</td></tr>";
    return;
  }

  $("macro-svc-body").innerHTML = lanes.map((l) => {
    let bCls = "neutral", bLabel = "Unknown";
    if (l.status === "ok") { bCls = "ok"; bLabel = "OK"; }
    else if (l.status === "degraded") { bCls = "warn"; bLabel = "Degraded"; }
    else if (l.status === "paused") { bCls = "warn"; bLabel = "Paused"; }
    else if (l.status === "down") { bCls = "err"; bLabel = "Down"; }

    const pollerHtml = l.ingest_on == null
      ? '<span class="muted">—</span>'
      : l.ingest_on
        ? '<span class="badge ok"><span class="dot"></span>ON</span>'
        : '<span class="badge warn"><span class="dot"></span>PAUSED</span>';

    return (
      "<tr>" +
        "<td><strong>" + esc(l.label) + "</strong>" +
          (l.detail ? '<div class="muted" style="font-size:11px;">' + esc(l.detail) + "</div>" : "") +
          (l.error ? '<div class="text-err" style="font-size:11px;margin-top:2px;">' + esc(l.error) + "</div>" : "") +
        "</td>" +
        '<td class="mono">' + esc(l.summary || "—") + "</td>" +
        "<td>" + pollerHtml + "</td>" +
        '<td class="mono muted" title="' + esc(l.last_sync_at || "") + '">' + esc(l.last_sync_at ? fmtAgo(l.last_sync_at) : "—") + "</td>" +
        '<td><span class="badge ' + bCls + '"><span class="dot"></span>' + esc(bLabel) + "</span></td>" +
      "</tr>"
    );
  }).join("");
}

function renderReleases(h) {
  const releases = h.releases || [];
  const filtered = releases.filter((r) => {
    if (relFilter === "error") return Boolean(r.error);
    if (relFilter === "sniper") return Boolean(r.is_sniper_active);
    if (relFilter === "seed") return r.source === "seed";
    return true;
  });

  if (!filtered.length) {
    $("releases-body").innerHTML = '<tr><td colspan="7" class="muted">No releases match this filter.</td></tr>';
    return;
  }

  $("releases-body").innerHTML = filtered.map((r) => {
    let badgeHtml = '<span class="badge ok"><span class="dot"></span>OK</span>';
    if (r.error) {
      badgeHtml = '<span class="badge err" title="' + esc(r.error) + '"><span class="dot"></span>Error</span>';
    } else if (r.is_sniper_active) {
      badgeHtml = '<span class="badge info"><span class="dot pulse"></span>Sniping</span>';
    } else if (!r.latest_period) {
      badgeHtml = '<span class="badge neutral"><span class="dot"></span>No Data</span>';
    } else if (r.source === "seed") {
      badgeHtml = '<span class="badge warn"><span class="dot"></span>Seeded</span>';
    }

    const pollDisabled = !apiKey ? ' disabled title="Unlock with MACRO_API_KEY to trigger manual poll"' : '';
    return (
      "<tr>" +
        "<td><strong>" + esc(r.name) + '</strong> <span class="muted" style="font-size:11px;">' + esc(r.agency) + "</span>" +
          (r.error ? '<div class="text-err" style="font-size:11px;margin-top:2px;">' + esc(r.error) + "</div>" : "") +
        "</td>" +
        '<td class="mono">' + esc(r.latest_period || "—") + "</td>" +
        '<td class="mono muted">' + esc(r.source || "—") + "</td>" +
        '<td class="mono muted" title="' + esc(r.captured_at || "") + '">' + esc(r.captured_at ? fmtAgo(r.captured_at) : "—") + "</td>" +
        '<td class="num ' + lagClass(r.lag_ms) + '">' + esc(fmtLag(r.lag_ms)) + "</td>" +
        "<td>" + badgeHtml + "</td>" +
        '<td style="text-align:right;"><button class="small poll-btn" data-release="' + esc(r.release) + '"' + pollDisabled + '>Poll</button></td>' +
      "</tr>"
    );
  }).join("");

  document.querySelectorAll(".poll-btn").forEach((btn) => {
    btn.onclick = () => triggerPoll(btn.getAttribute("data-release"), btn);
  });
}

function renderSources(h) {
  const entries = Object.entries(h.sources || {});
  const ready = entries.filter(([, v]) => v === "live" || v === "configured").length;
  $("sources-summary").textContent = ready + " / " + entries.length + " ready";

  $("sources-body").innerHTML = entries.map(([key, state]) => {
    const meta = SOURCE_META[key] || { label: key, note: {} };
    let cls = "neutral";
    if (state === "live" || state === "configured") cls = "ok";
    else if (state === "degraded" || state === "needs_key") cls = "warn";
    const note = meta.note[state] || "";
    return (
      "<tr>" +
        "<td><strong>" + esc(meta.label) + "</strong></td>" +
        '<td><span class="badge ' + cls + '"><span class="dot"></span>' + esc(state) + "</span></td>" +
        '<td class="muted" style="font-size:11.5px;">' + esc(note) + "</td>" +
      "</tr>"
    );
  }).join("");
}

function renderScheduler(h) {
  const s = h.scheduler || {};
  const badge = $("sched-badge");
  if (s.running) {
    badge.className = "badge ok";
    badge.innerHTML = '<span class="dot"></span>Running';
  } else {
    badge.className = "badge neutral";
    badge.innerHTML = '<span class="dot"></span>Stopped';
  }

  const items = [
    ["NY Calendar Day", s.calendar_day || "not refreshed"],
    ["Today Releases", String(s.today_releases_count ?? 0)],
    ["Last Tick", s.last_tick_at ? fmtAgo(s.last_tick_at) : "never"],
    ["Backfill Status", s.backfill_status || "idle"],
    ["Calendar Refresh", s.last_calendar_refresh_at ? fmtAgo(s.last_calendar_refresh_at) : "never"],
    ["Consensus Prefetch", s.last_consensus_prefetch ? fmtAgo(s.last_consensus_prefetch) : "never"],
    ["Speeches Poll", s.last_speeches_poll_at ? fmtAgo(s.last_speeches_poll_at) : "never"],
    ["Active Snipers", (s.active_snipers || []).length ? s.active_snipers.join(", ") : "none"],
    ["In-Flight Jobs", (s.in_flight || []).length ? s.in_flight.join(", ") : "none"],
    ["Poll Window", s.poll_config ? (s.poll_config.burst_interval_ms + "ms burst / " + s.poll_config.poll_window_minutes + "m") : "—"],
  ];

  $("sched-grid").innerHTML = items.map(([k, v]) =>
    '<div class="kv-item"><span class="kv-k">' + esc(k) + '</span><span class="kv-v" title="' + esc(v) + '">' + esc(v) + "</span></div>"
  ).join("");
}

function renderDatabase(h) {
  const d = h.database || {};
  const badge = $("db-badge");
  if (d.ok) {
    badge.className = "badge ok";
    badge.innerHTML = '<span class="dot"></span>Connected · ' + esc(d.ping_ms) + "ms";
  } else {
    badge.className = "badge err";
    badge.innerHTML = '<span class="dot"></span>Unreachable';
  }

  const c = d.counts || {};
  const items = [
    ["Engine", d.engine || "—"],
    ["Node Runtime", h.runtime?.node_version || "—"],
    ["Release Prints", String(c.prints ?? "—")],
    ["Calendar Entries", String(c.calendar_entries ?? "—")],
    ["FOMC Decisions", String(c.fomc_decisions ?? "—")],
    ["FOMC Minutes", String(c.fomc_minutes ?? "—")],
    ["Fed Speeches", String(c.fed_speeches ?? "—")],
    ["Webhooks", String(c.webhooks ?? "—")],
  ];
  if (d.error) items.unshift(["Error", d.error]);

  $("db-grid").innerHTML = items.map(([k, v]) =>
    '<div class="kv-item"><span class="kv-k">' + esc(k) + '</span><span class="kv-v" title="' + esc(v) + '">' + esc(v) + "</span></div>"
  ).join("");
}

function renderLatency(h) {
  const rows = h.latency || [];
  if (!rows.length) {
    $("latency-body").innerHTML = '<tr><td colspan="5" class="muted">No live captures with timestamps recorded yet.</td></tr>';
    return;
  }
  const maxLag = Math.max(5000, ...rows.map((r) => r.lag_ms || 0));
  $("latency-body").innerHTML = rows.map((r) => {
    const pct = r.lag_ms == null ? 0 : Math.min(100, Math.max(4, Math.round((r.lag_ms / maxLag) * 100)));
    const color = r.lag_ms == null ? "var(--muted)" : r.lag_ms <= 2000 ? "var(--green)" : r.lag_ms <= 15000 ? "var(--amber)" : "var(--red)";
    return (
      "<tr>" +
        "<td><strong>" + esc(r.release) + "</strong></td>" +
        '<td class="mono">' + esc(r.period) + "</td>" +
        '<td class="mono muted">' + esc(r.source) + "</td>" +
        '<td class="mono muted">' + esc((r.captured_at || "").replace("T", " ").slice(0, 19)) + "Z</td>" +
        '<td class="num">' +
          '<span class="lag-cell">' +
            '<span class="lag-bar-track"><span class="lag-bar-fill" style="width:' + pct + '%;background:' + color + ';"></span></span>' +
            '<span class="' + lagClass(r.lag_ms) + '">' + esc(fmtLag(r.lag_ms)) + "</span>" +
          "</span>" +
        "</td>" +
      "</tr>"
    );
  }).join("");
}

function renderWebhookSummary(h) {
  const w = h.webhooks || {};
  const secretBadge = w.configured
    ? '<span class="badge ok"><span class="dot"></span>Secret Configured</span>'
    : '<span class="badge neutral"><span class="dot"></span>Secret Not Set</span>';
  $("wh-summary").innerHTML =
    secretBadge +
    '<span class="mono">Subscriptions: <strong>' + esc(w.subscriptions ?? 0) + "</strong></span>" +
    '<span class="mono text-ok">Delivered (24h): <strong>' + esc(w.delivered_24h ?? 0) + "</strong></span>" +
    '<span class="mono ' + ((w.failed_24h ?? 0) > 0 ? "text-err" : "muted") + '">Failed (24h): <strong>' + esc(w.failed_24h ?? 0) + "</strong></span>" +
    '<span class="mono ' + ((w.pending ?? 0) > 0 ? "text-warn" : "muted") + '">Pending: <strong>' + esc(w.pending ?? 0) + "</strong></span>";
}

async function loadWebhookDeliveries() {
  if (!apiKey) {
    $("wh-body").innerHTML =
      '<div class="unlock-hint">' +
        '<span>Enter <code class="mono">MACRO_API_KEY</code> in the top bar to inspect webhook delivery logs, replay failed deliveries, and trigger manual release polls.</span>' +
      '</div>';
    return;
  }
  try {
    const qs = whFilter === "all" ? "?limit=25" : "?status=" + encodeURIComponent(whFilter) + "&limit=25";
    const res = await fetch("/webhooks/deliveries" + qs, { headers: { "x-api-key": apiKey } });
    if (res.status === 401) {
      $("wh-body").innerHTML = '<div class="unlock-hint"><span class="text-err">Invalid API key — could not load webhook delivery logs.</span></div>';
      return;
    }
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    const list = data.deliveries || [];
    if (!list.length) {
      $("wh-body").innerHTML = '<div class="unlock-hint"><span>No webhook deliveries found' + (whFilter !== "all" ? " with status " + esc(whFilter) : "") + '.</span></div>';
      return;
    }
    $("wh-body").innerHTML =
      '<div class="table-wrap"><table>' +
        '<thead><tr><th>Event</th><th>Target</th><th>Status</th><th class="num">HTTP</th><th class="num">Attempts</th><th>Last Error</th><th>Created</th><th style="text-align:right;">Action</th></tr></thead>' +
        '<tbody>' +
        list.map((d) => {
          const cls = d.status === "delivered" ? "ok" : d.status === "failed" ? "err" : "warn";
          return (
            "<tr>" +
              '<td class="mono"><strong>' + esc(d.event_type) + '</strong> <span class="muted">' + esc(d.event_key) + "</span></td>" +
              '<td class="mono muted" style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(d.url) + '">' + esc(d.url) + "</td>" +
              '<td><span class="badge ' + cls + '"><span class="dot"></span>' + esc(d.status) + "</span></td>" +
              '<td class="num">' + esc(d.http_status ?? "—") + "</td>" +
              '<td class="num">' + esc(d.attempts) + "</td>" +
              '<td class="text-err" style="font-size:11.5px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(d.last_error || "") + '">' + esc(d.last_error || "—") + "</td>" +
              '<td class="mono muted" title="' + esc(d.created_at) + '">' + esc(fmtAgo(d.created_at)) + "</td>" +
              '<td style="text-align:right;"><button class="small replay-btn" data-id="' + esc(d.id) + '">Replay</button></td>' +
            "</tr>"
          );
        }).join("") +
        "</tbody></table></div>";

    document.querySelectorAll(".replay-btn").forEach((btn) => {
      btn.onclick = () => replayDelivery(btn.getAttribute("data-id"), btn);
    });
  } catch (err) {
    $("wh-body").innerHTML = '<div class="unlock-hint"><span class="text-err">Failed to load deliveries: ' + esc(err.message) + '</span></div>';
  }
}

async function triggerPoll(release, btn) {
  if (!apiKey) {
    showToast("Enter MACRO_API_KEY first to trigger a manual poll.", "err");
    return;
  }
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Polling...";
  try {
    const res = await fetch("/admin/poll/" + encodeURIComponent(release), {
      method: "POST",
      headers: { "x-api-key": apiKey, "content-type": "application/json" },
      body: "{}",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast("Poll " + release + " failed: " + (data.message || data.error || res.status), "err");
    } else {
      showToast("Polled " + release + ": " + (data.status || (data.created != null ? data.created + " new" : "ok")), "ok");
    }
    await refreshAll();
  } catch (err) {
    showToast("Poll " + release + " error: " + err.message, "err");
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
}

async function replayDelivery(id, btn) {
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Replaying...";
  try {
    const res = await fetch("/webhooks/deliveries/" + encodeURIComponent(id) + "/replay", {
      method: "POST",
      headers: { "x-api-key": apiKey },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast("Replay failed: " + (data.message || data.error || res.status), "err");
    } else {
      showToast("Replay finished with status: " + (data.status || "done"), data.status === "delivered" ? "ok" : "err");
    }
    await refreshAll();
  } catch (err) {
    showToast("Replay error: " + err.message, "err");
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
}

async function refreshAll() {
  try {
    const res = await fetch("/health");
    if (!res.ok) throw new Error("HTTP " + res.status);
    const h = await res.json();
    renderHealth(h);
  } catch (err) {
    const banner = $("status-banner");
    banner.className = "status-banner unhealthy";
    $("status-icon").innerHTML = statusIconSvg("unhealthy");
    $("status-title").textContent = "Health Endpoint Unreachable";
    $("status-sub").textContent = "Could not reach /health (" + err.message + ")";
    $("last-checked").textContent = "failed " + new Date().toTimeString().slice(0, 8);
  }
  await loadWebhookDeliveries();
}

// Wire controls
$("refresh-btn").onclick = () => void refreshAll();
$("auto-btn").onclick = () => {
  autoRefresh = !autoRefresh;
  $("auto-btn").className = autoRefresh ? "toggle-on" : "";
  $("auto-btn").textContent = autoRefresh ? "Auto 10s" : "Auto Off";
};
$("unlock-btn").onclick = () => {
  apiKey = $("api-key").value.trim();
  if (apiKey) {
    sessionStorage.setItem("macro_api_key", apiKey);
    $("unlock-btn").textContent = "Unlocked";
    showToast("API key saved for this session. Operator actions unlocked.", "ok");
  } else {
    sessionStorage.removeItem("macro_api_key");
    $("unlock-btn").textContent = "Unlock";
  }
  if (lastHealth) {
    renderReleases(lastHealth);
    renderFredBoards(lastHealth);
    renderMacroService(lastHealth);
  }
  void loadWebhookDeliveries();
};
$("api-key").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("unlock-btn").click();
});
$("poll-speeches-btn").onclick = () => triggerPoll("speeches", $("poll-speeches-btn"));

document.querySelectorAll("[data-rel-filter]").forEach((btn) => {
  btn.onclick = () => {
    relFilter = btn.getAttribute("data-rel-filter");
    document.querySelectorAll("[data-rel-filter]").forEach((b) => b.classList.toggle("active", b === btn));
    if (lastHealth) renderReleases(lastHealth);
  };
});

document.querySelectorAll("[data-wh-filter]").forEach((btn) => {
  btn.onclick = () => {
    whFilter = btn.getAttribute("data-wh-filter");
    document.querySelectorAll("[data-wh-filter]").forEach((b) => b.classList.toggle("active", b === btn));
    void loadWebhookDeliveries();
  };
});

void refreshAll();
setInterval(() => {
  if (autoRefresh) void refreshAll();
}, 10_000);
</script>
</body>
</html>
`;

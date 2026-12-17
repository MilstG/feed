export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>US Macro Feed — Live Terminal</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2358a6ff' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='22 12 18 12 15 21 9 3 6 12 2 12'/%3E%3C/svg%3E" />
<style>
  :root {
    --bg: #0b0e14; --panel: #121722; --border: #1f2736; --text: #e6edf3;
    --muted: #8b949e; --accent: #58a6ff; --green: #3fb950; --red: #f85149; --amber: #d29922;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    background: var(--bg); color: var(--text); font-size: 13px; line-height: 1.45;
  }
  header {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 12px; padding: 14px 20px; border-bottom: 1px solid var(--border); background: var(--panel);
  }
  .brand { font-weight: 700; font-size: 15px; letter-spacing: 0.4px; }
  .pill {
    display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px;
    border-radius: 999px; font-size: 11px; border: 1px solid var(--border); color: var(--muted);
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
  .dot.live { background: var(--green); box-shadow: 0 0 8px var(--green); }
  .dot.err { background: var(--red); }
  .auth { display: flex; gap: 8px; align-items: center; }
  input {
    background: var(--bg); color: var(--text); border: 1px solid var(--border);
    padding: 6px 10px; border-radius: 6px; font: inherit; width: 240px;
  }
  button {
    background: var(--accent); color: #0b0e14; border: none; padding: 6px 12px;
    border-radius: 6px; font: inherit; font-weight: 700; cursor: pointer;
  }
  button.secondary { background: transparent; color: var(--text); border: 1px solid var(--border); }
  main { padding: 18px 20px; display: grid; gap: 16px; grid-template-columns: repeat(12, 1fr); }
  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 8px;
    padding: 14px 16px; overflow: hidden;
  }
  .span-12 { grid-column: span 12; }
  .span-8 { grid-column: span 8; }
  .span-6 { grid-column: span 6; }
  .span-4 { grid-column: span 4; }
  @media (max-width: 960px) { .span-8, .span-6, .span-4 { grid-column: span 12; } }
  h2 {
    margin: 0 0 10px 0; font-size: 12px; text-transform: uppercase;
    letter-spacing: 0.8px; color: var(--muted); display: flex; justify-content: space-between;
  }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border); }
  th { color: var(--muted); font-weight: 600; font-size: 11px; text-transform: uppercase; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .pos { color: var(--green); }
  .neg { color: var(--red); }
  .warn { color: var(--amber); }
  .muted { color: var(--muted); }
  .countdown { font-size: 22px; font-weight: 700; color: var(--accent); }
  .diff-add { color: var(--green); background: rgba(63,185,80,0.08); padding: 4px 6px; border-radius: 4px; margin: 4px 0; }
  .diff-rem { color: var(--red); background: rgba(248,81,73,0.08); padding: 4px 6px; border-radius: 4px; margin: 4px 0; text-decoration: line-through; }
  .feed-item { padding: 6px 0; border-bottom: 1px solid var(--border); }
  .feed-item:last-child { border-bottom: none; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
</style>
</head>
<body>
<header>
  <div style="display:flex;align-items:center;gap:12px;">
    <span class="brand">US MACRO FEED</span>
    <span class="pill"><span id="sse-dot" class="dot"></span><span id="sse-status">disconnected</span></span>
    <span class="pill" id="sniper-pill">snipers: 0</span>
    <a class="pill" href="/status" style="color:var(--text);border-color:#2b364a;">Health &amp; Status</a>
  </div>
  <div class="auth">
    <input id="api-key" type="password" placeholder="Paste MACRO_API_KEY" autocomplete="off" />
    <button id="connect-btn">Connect</button>
    <button id="refresh-btn" class="secondary">Refresh</button>
  </div>
</header>

<main>
  <section class="card span-4">
    <h2>Next Release <span id="tz-label">ET</span></h2>
    <div id="next-name" class="muted">Enter API key to load calendar</div>
    <div id="next-countdown" class="countdown">--:--:--</div>
    <div id="next-meta" class="muted" style="margin-top:4px;"></div>
  </section>

  <section class="card span-8">
    <h2>Live Event Stream <span class="muted">/stream SSE</span></h2>
    <div id="stream-log" class="muted">Waiting for live events...</div>
  </section>

  <section class="card span-12">
    <h2>Latest Macro Prints <span class="muted">actual / consensus / surprise / prior / lag</span></h2>
    <div style="overflow-x:auto;">
      <table>
        <thead>
          <tr>
            <th>Release</th><th>Period</th><th>Metric</th>
            <th class="num">Actual</th><th class="num">Est</th><th class="num">Surprise</th>
            <th class="num">Prior</th><th class="num">Rev</th><th>Source</th><th class="num">Lag</th>
          </tr>
        </thead>
        <tbody id="prints-body"><tr><td colspan="10" class="muted">Not connected</td></tr></tbody>
      </table>
    </div>
  </section>

  <section class="card span-6">
    <h2>FOMC Latest & Statement Diff</h2>
    <div id="fomc-box" class="muted">Not connected</div>
  </section>

  <section class="card span-6">
    <h2>Federal Reserve Speeches</h2>
    <div id="speeches-box" class="muted">Not connected</div>
  </section>
</main>

<script>
const $ = (id) => document.getElementById(id);
let apiKey = sessionStorage.getItem("macro_api_key") || "";
let nextEventIso = null;
let streamController = null;

if (apiKey) $("api-key").value = apiKey;

async function api(path) {
  const res = await fetch(path, { headers: { "x-api-key": apiKey } });
  if (!res.ok) throw new Error(res.status + " " + res.statusText);
  return res.json();
}

function fmtNum(v, unit) {
  if (v == null) return "—";
  return unit === "pct" ? v + "%" : unit === "thousands" ? v + "k" : String(v);
}

function fmtLag(ms) {
  if (ms == null) return "—";
  return ms < 1000 ? ms + "ms" : (ms / 1000).toFixed(2) + "s";
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

async function loadAll() {
  if (!apiKey) return;
  try {
    const [health, cal, printsRes, fomc, speechesRes] = await Promise.all([
      fetch("/health").then((r) => r.json()),
      api("/calendar"),
      api("/prints/latest"),
      api("/fomc/latest").catch(() => null),
      api("/fed/speeches?limit=8").catch(() => ({ speeches: [] })),
    ]);

    const snipers = health.scheduler?.active_snipers?.length ?? 0;
    $("sniper-pill").textContent = "snipers: " + snipers;

    // Next upcoming calendar entry (uses DST-accurate scheduled_at from server)
    const now = Date.now();
    const upcoming = (cal.entries || [])
      .map((e) => ({ ...e, ts: e.scheduled_at ? Date.parse(e.scheduled_at) : Date.parse(e.date + "T" + e.time + ":00-05:00") }))
      .filter((e) => Number.isFinite(e.ts) && e.ts > now)
      .sort((a, b) => a.ts - b.ts)[0];
    if (upcoming) {
      $("next-name").textContent = upcoming.name + " (" + upcoming.period + ")";
      $("next-meta").textContent = upcoming.date + " " + upcoming.time + " ET • " + upcoming.agency;
      nextEventIso = upcoming.ts;
    } else {
      $("next-name").textContent = "No remaining releases this week";
      $("next-countdown").textContent = "—";
      nextEventIso = null;
    }

    // Prints table
    const rows = [];
    for (const p of printsRes.prints || []) {
      for (const [metric, m] of Object.entries(p.metrics || {})) {
        const sClass = m.surprise > 0 ? "pos" : m.surprise < 0 ? "neg" : "muted";
        const sText = m.surprise == null ? "—" : (m.surprise > 0 ? "+" : "") + fmtNum(m.surprise, m.unit);
        rows.push(
          "<tr>" +
            "<td><strong>" + esc(p.name) + "</strong></td>" +
            "<td>" + esc(p.period) + "</td>" +
            "<td>" + esc(metric) + "</td>" +
            "<td class='num'><strong>" + esc(fmtNum(m.actual, m.unit)) + "</strong></td>" +
            "<td class='num muted'>" + esc(fmtNum(m.consensus, m.unit)) + "</td>" +
            "<td class='num " + sClass + "'>" + esc(sText) + "</td>" +
            "<td class='num muted'>" + esc(fmtNum(m.prior, m.unit)) + "</td>" +
            "<td class='num muted'>" + esc(fmtNum(m.revised_prior, m.unit)) + "</td>" +
            "<td class='muted'>" + esc(p.source) + "</td>" +
            "<td class='num muted'>" + esc(fmtLag(p.lag_ms)) + "</td>" +
          "</tr>"
        );
      }
    }
    $("prints-body").innerHTML = rows.join("") || "<tr><td colspan='10' class='muted'>No prints</td></tr>";

    // FOMC box
    if (fomc) {
      let html = "<div><strong>" + esc(fomc.headline) + "</strong></div>";
      html += "<div class='muted' style='margin:4px 0 8px;'>Lag: " + esc(fmtLag(fomc.lag_ms)) +
        (fomc.statement_url ? " • <a href='" + esc(fomc.statement_url) + "' target='_blank'>Statement</a>" : "") + "</div>";
      if (fomc.statement_diff) {
        html += "<div class='muted'>Diff vs " + esc(fomc.statement_diff.prior_meeting_date) + ":</div>";
        for (const s of fomc.statement_diff.added_sentences || []) html += "<div class='diff-add'>+ " + esc(s) + "</div>";
        for (const s of fomc.statement_diff.removed_sentences || []) html += "<div class='diff-rem'>- " + esc(s) + "</div>";
      }
      $("fomc-box").innerHTML = html;
    }

    // Speeches box
    const speeches = speechesRes.speeches || [];
    $("speeches-box").innerHTML = speeches.length
      ? speeches.map((s) =>
          "<div class='feed-item'><div><strong>" + esc(s.speaker) + "</strong> <span class='muted'>" +
          esc((s.published_at || "").slice(0, 10)) + "</span></div><div><a href='" + esc(s.url) +
          "' target='_blank'>" + esc(s.title) + "</a></div></div>"
        ).join("")
      : "<span class='muted'>No speeches captured yet</span>";
  } catch (err) {
    $("sse-dot").className = "dot err";
    $("sse-status").textContent = "error: " + err.message;
  }
}

async function startStream() {
  if (streamController) streamController.abort();
  streamController = new AbortController();
  $("sse-dot").className = "dot";
  $("sse-status").textContent = "connecting...";
  try {
    const res = await fetch("/stream", { headers: { "x-api-key": apiKey }, signal: streamController.signal });
    if (!res.ok) throw new Error(res.status + " " + res.statusText);
    $("sse-dot").className = "dot live";
    $("sse-status").textContent = "live";
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\\n\\n");
      buffer = parts.pop() || "";
      for (const chunk of parts) {
        const dataLine = chunk.split("\\n").find((l) => l.startsWith("data: "));
        if (!dataLine) continue;
        const ev = JSON.parse(dataLine.slice(6));
        prependEvent(ev);
        void loadAll();
      }
    }
  } catch (err) {
    if (err.name === "AbortError") return;
    $("sse-dot").className = "dot err";
    $("sse-status").textContent = "reconnecting...";
    setTimeout(() => { if (apiKey) void startStream(); }, 3000);
  }
}

function prependEvent(ev) {
  const el = $("stream-log");
  if (el.classList.contains("muted")) { el.classList.remove("muted"); el.innerHTML = ""; }
  const div = document.createElement("div");
  div.className = "feed-item";
  div.innerHTML = "<span class='muted'>" + esc((ev.at || "").slice(11, 19)) + "Z</span> " +
    "<strong>[" + esc(ev.type) + "]</strong> " + esc(ev.headline || (ev.release + " " + ev.period)) +
    (ev.lag_ms != null ? " <span class='pos'>(" + esc(fmtLag(ev.lag_ms)) + ")</span>" : "");
  el.prepend(div);
  while (el.children.length > 15) el.lastChild.remove();
}

setInterval(() => {
  if (!nextEventIso) return;
  const diff = Math.max(0, Math.floor((nextEventIso - Date.now()) / 1000));
  const h = String(Math.floor(diff / 3600)).padStart(2, "0");
  const m = String(Math.floor((diff % 3600) / 60)).padStart(2, "0");
  const s = String(diff % 60).padStart(2, "0");
  $("next-countdown").textContent = h + ":" + m + ":" + s;
}, 1000);

$("connect-btn").onclick = () => {
  apiKey = $("api-key").value.trim();
  sessionStorage.setItem("macro_api_key", apiKey);
  void loadAll();
  void startStream();
};
$("refresh-btn").onclick = () => void loadAll();

if (apiKey) { void loadAll(); void startStream(); }
</script>
</body>
</html>
`;

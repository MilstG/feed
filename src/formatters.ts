import type { FeedEvent } from "./events.js";

export type WebhookFormat = "json" | "discord" | "slack" | "telegram";

export const VALID_WEBHOOK_FORMATS: WebhookFormat[] = ["json", "discord", "slack", "telegram"];

export interface WebhookFilter {
  releases?: string[];
  event_types?: string[];
  min_surprise_abs?: number;
  speakers?: string[];
}

export function isValidWebhookFormat(value: unknown): value is WebhookFormat {
  return typeof value === "string" && (VALID_WEBHOOK_FORMATS as string[]).includes(value);
}

export function sanitizeWebhookFilter(raw: unknown): WebhookFilter {
  if (!raw || typeof raw !== "object") return {};
  const input = raw as Record<string, unknown>;
  const filter: WebhookFilter = {};
  if (Array.isArray(input.releases)) {
    const clean = input.releases.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim());
    if (clean.length) filter.releases = [...new Set(clean)];
  }
  if (Array.isArray(input.event_types)) {
    const clean = input.event_types.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim());
    if (clean.length) filter.event_types = [...new Set(clean)];
  }
  if (typeof input.min_surprise_abs === "number" && Number.isFinite(input.min_surprise_abs) && input.min_surprise_abs >= 0) {
    filter.min_surprise_abs = input.min_surprise_abs;
  }
  if (Array.isArray(input.speakers)) {
    const clean = input.speakers.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim());
    if (clean.length) filter.speakers = [...new Set(clean)];
  }
  return filter;
}

export function matchesWebhookFilter(
  event: FeedEvent,
  filter?: WebhookFilter | null,
  format?: WebhookFormat,
): boolean {
  // Routine FRED board snapshots (housing, liquidity, vix) are JSON API/push notifications by default.
  // Avoid spamming Discord/Slack/Telegram subscribers unless they explicitly opt into "fred_board".
  if (
    event.type === "fred_board" &&
    format &&
    format !== "json" &&
    !filter?.event_types?.includes("fred_board")
  ) {
    return false;
  }

  if (!filter) return true;

  if (filter.event_types?.length && !filter.event_types.includes(event.type)) {
    return false;
  }

  if (filter.releases?.length) {
    const releaseKey =
      event.release ??
      (event.type === "fomc"
        ? "fomc"
        : event.type === "fomc_minutes"
          ? "fomc_minutes"
          : event.type === "treasury_auction"
            ? "treasury_auction"
            : event.type === "fred_board"
              ? (event.board ?? null)
              : null);
    if (!releaseKey || !filter.releases.includes(releaseKey)) {
      return false;
    }
  }

  if (filter.speakers?.length && event.type === "speech") {
    const speaker = (event.speech?.speaker ?? "").toLowerCase();
    const matched = filter.speakers.some((s) => speaker.includes(s.toLowerCase()));
    if (!matched) return false;
  }

  if (filter.min_surprise_abs != null && event.type === "print") {
    const metrics = event.print?.metrics ?? {};
    const maxAbsSurprise = Object.values(metrics).reduce((max, m) => {
      if (m.surprise == null) return max;
      return Math.max(max, Math.abs(m.surprise));
    }, -1);
    if (maxAbsSurprise < filter.min_surprise_abs) return false;
  }

  return true;
}

function eventTitle(event: FeedEvent): string {
  if (event.headline) return event.headline;
  if (event.type === "print") return `${event.release?.toUpperCase() ?? "PRINT"} ${event.period ?? ""}`.trim();
  if (event.type === "fomc") return `FOMC Decision ${event.meeting_date ?? ""}`.trim();
  if (event.type === "fomc_minutes") return `FOMC Minutes ${event.meeting_date ?? ""}`.trim();
  if (event.type === "speech") return `${event.speech?.speaker ?? "Fed Speech"}: ${event.speech?.title ?? ""}`.trim();
  if (event.type === "treasury_auction") return event.treasury_auction?.headline ?? "US Treasury Auction";
  if (event.type === "fred_board") return `FRED ${event.board ?? "board"} updated`;
  return `Macro Event (${event.type})`;
}

function buildDetailLines(event: FeedEvent): Array<{ name: string; value: string }> {
  const fields: Array<{ name: string; value: string }> = [];
  if (event.type === "print" && event.print) {
    for (const [key, m] of Object.entries(event.print.metrics)) {
      if (m.actual == null) continue;
      const unit = m.unit === "pct" ? "%" : m.unit === "thousands" ? "k" : "";
      const parts = [`Actual: **${m.actual}${unit}**`];
      if (m.consensus != null) parts.push(`Est: ${m.consensus}${unit}`);
      if (m.surprise != null) parts.push(`Surp: ${m.surprise > 0 ? "+" : ""}${m.surprise}${unit}`);
      if (m.prior != null) parts.push(`Prior: ${m.prior}${unit}`);
      fields.push({ name: key, value: parts.join(" · ") });
    }
  } else if (event.type === "fomc" && event.fomc) {
    const f = event.fomc;
    if (f.target_low != null && f.target_high != null) {
      fields.push({ name: "Target Range", value: `${f.target_low}% – ${f.target_high}%` });
    }
    if (f.change_bps != null) {
      fields.push({ name: "Change", value: `${f.change_bps > 0 ? "+" : ""}${f.change_bps} bps` });
    }
    if (f.vote_for != null && f.vote_against != null) {
      fields.push({ name: "Vote", value: `${f.vote_for}-${f.vote_against}` });
    }
    if (f.statement_diff) {
      fields.push({
        name: "Statement Diff",
        value: `+${f.statement_diff.added_sentences.length} / -${f.statement_diff.removed_sentences.length} sentences`,
      });
    }
  } else if (event.type === "fomc_minutes" && event.fomc_minutes) {
    const m = event.fomc_minutes;
    fields.push({ name: "Tone", value: `${m.tone.toUpperCase()} (hawkish ${m.hawkish_count}, dovish ${m.dovish_count})` });
  } else if (event.type === "speech" && event.speech) {
    fields.push({ name: "Speaker", value: event.speech.speaker });
    if (event.speech.location) fields.push({ name: "Location", value: event.speech.location });
  } else if (event.type === "treasury_auction" && event.treasury_auction) {
    const a = event.treasury_auction;
    if (a.high_yield != null) fields.push({ name: "High Yield", value: `${a.high_yield}%` });
    if (a.bid_to_cover != null) fields.push({ name: "Bid-to-Cover", value: `${a.bid_to_cover}x` });
    if (a.indirect_pct != null) fields.push({ name: "Indirects", value: `${a.indirect_pct}%` });
  } else if (event.type === "fred_board") {
    if (event.board) fields.push({ name: "Board", value: event.board });
    if (event.as_of) fields.push({ name: "As Of", value: event.as_of });
    if (event.summary) {
      for (const [k, v] of Object.entries(event.summary)) {
        if (v != null && (typeof v === "string" || typeof v === "number" || typeof v === "boolean")) {
          fields.push({ name: k, value: String(v) });
        }
      }
    }
  }
  if (event.lag_ms != null) {
    fields.push({ name: "Capture Lag", value: `${(event.lag_ms / 1000).toFixed(2)}s` });
  }
  return fields;
}

function accentColor(event: FeedEvent): number {
  if (event.type === "fomc") return 0xf59e0b; // amber
  if (event.type === "fomc_minutes") {
    const tone = event.fomc_minutes?.tone;
    return tone === "hawkish" ? 0xef4444 : tone === "dovish" ? 0x10b981 : 0x64748b;
  }
  if (event.type === "treasury_auction") return 0x8b5cf6; // purple
  if (event.type === "speech") return 0x3b82f6; // blue
  if (event.type === "fred_board") return 0x06b6d4; // cyan
  if (event.type === "print" && event.print) {
    const surprises = Object.values(event.print.metrics)
      .map((m) => m.surprise)
      .filter((s): s is number => s != null);
    if (surprises.length) {
      if (surprises[0] > 0) return 0x10b981;
      if (surprises[0] < 0) return 0xef4444;
    }
  }
  return 0x0ea5e9;
}

export function formatWebhookPayload(
  event: FeedEvent,
  format: WebhookFormat = "json",
  metadata?: Record<string, unknown>,
): string {
  if (format === "json") {
    return JSON.stringify(event);
  }

  const title = eventTitle(event);
  const fields = buildDetailLines(event);
  const sourceUrl =
    event.print?.source_url ??
    event.fomc?.statement_url ??
    event.fomc_minutes?.minutes_url ??
    event.speech?.url ??
    event.treasury_auction?.source_url ??
    undefined;

  if (format === "discord") {
    return JSON.stringify({
      username: "US Macro Feed",
      embeds: [
        {
          title: title.slice(0, 250),
          url: sourceUrl,
          color: accentColor(event),
          fields: fields.slice(0, 12).map((f) => ({ name: f.name, value: f.value, inline: true })),
          footer: { text: `source: ${event.source ?? event.type}` },
          timestamp: event.at,
        },
      ],
    });
  }

  if (format === "slack") {
    const blocks: Array<Record<string, unknown>> = [
      {
        type: "header",
        text: { type: "plain_text", text: title.slice(0, 150), emoji: true },
      },
    ];
    if (fields.length) {
      blocks.push({
        type: "section",
        fields: fields.slice(0, 10).map((f) => ({
          type: "mrkdwn",
          text: `*${f.name}*\n${f.value.replace(/\*\*/g, "*")}`,
        })),
      });
    }
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `Type: \`${event.type}\` | Source: \`${event.source ?? "official"}\`${sourceUrl ? ` | <${sourceUrl}|Source>` : ""}`,
        },
      ],
    });
    return JSON.stringify({ text: title, blocks });
  }

  // Telegram Bot API sendMessage payload
  const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = [`<b>${escapeHtml(title)}</b>`];
  for (const f of fields) {
    lines.push(`• <b>${escapeHtml(f.name)}:</b> ${escapeHtml(f.value.replace(/\*\*/g, ""))}`);
  }
  if (sourceUrl) lines.push(`<a href="${escapeHtml(sourceUrl)}">Official Source</a>`);
  const payload: Record<string, unknown> = {
    text: lines.join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };
  if (metadata && (typeof metadata.chat_id === "string" || typeof metadata.chat_id === "number")) {
    payload.chat_id = metadata.chat_id;
  }
  return JSON.stringify(payload);
}

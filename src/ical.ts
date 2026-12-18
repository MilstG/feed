import { DateTime } from "luxon";
import type { StoredCalendarEntry } from "./store.js";

function escapeIcs(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function formatUtcIcs(iso: string): string {
  return DateTime.fromISO(iso, { zone: "utc" }).toFormat("yyyyMMdd'T'HHmmss'Z'");
}

export interface CachedConsensusEntry {
  value: number;
  source: string;
}

/**
 * Renders upcoming US macro calendar entries as an RFC 5545 iCalendar (.ics) feed,
 * embedding pre-fetched consensus/nowcast estimates in each event description.
 */
export function renderCalendarIcs(
  entries: StoredCalendarEntry[],
  consensusByKey: Map<string, Record<string, CachedConsensusEntry>> = new Map(),
): string {
  const nowStamp = DateTime.utc().toFormat("yyyyMMdd'T'HHmmss'Z'");
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//US Macro Feed//Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:US Macro Releases",
    "X-WR-TIMEZONE:America/New_York",
  ];

  for (const entry of entries) {
    if (!entry.scheduled_at) continue;
    const startDt = DateTime.fromISO(entry.scheduled_at, { zone: "utc" });
    if (!startDt.isValid) continue;
    const endDt = startDt.plus({ minutes: entry.release === "fomc" ? 60 : 15 });

    const uid = `${entry.release}-${entry.period}-${entry.date}@us-macro-feed`;
    const estSuffix = entry.estimate ? ` [${entry.estimate}]` : "";
    const summary = `${entry.name}${estSuffix} (${entry.period})`;

    const descParts = [
      `Release: ${entry.name}`,
      `Agency: ${entry.agency}`,
      `Period: ${entry.period}`,
      `Scheduled: ${entry.date} ${entry.time} ET`,
    ];

    const consensus = consensusByKey.get(`${entry.release}:${entry.period}`);
    if (consensus && Object.keys(consensus).length > 0) {
      const formatted = Object.entries(consensus)
        .map(([metric, info]) => `${metric}: ${info.value} (${info.source})`)
        .join(", ");
      descParts.push(`Consensus: ${formatted}`);
    }
    if (entry.source_url) {
      descParts.push(`Source: ${entry.source_url}`);
    }

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${escapeIcs(uid)}`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART:${formatUtcIcs(startDt.toISO()!)}`);
    lines.push(`DTEND:${formatUtcIcs(endDt.toISO()!)}`);
    lines.push(`SUMMARY:${escapeIcs(summary)}`);
    lines.push(`DESCRIPTION:${escapeIcs(descParts.join("\n"))}`);
    lines.push(`CATEGORIES:US-MACRO,${escapeIcs(entry.agency.toUpperCase())}`);
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return `${lines.join("\r\n")}\r\n`;
}

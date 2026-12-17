import { createHash } from "node:crypto";
import { DateTime } from "luxon";
import { ZONE, atNewYork, federalHolidays } from "./domain.js";

const USER_AGENT = "us-macro-feed/1.0 (personal research feed; contact via repository owner)";
const NO_CACHE_HEADERS = {
  "cache-control": "no-cache, no-store, max-age=0",
  pragma: "no-cache",
};

export interface FomcMinutesRecord {
  meeting_date: string;
  headline?: string;
  released_at: string | null;
  captured_at: string | null;
  minutes_url: string | null;
  summary_text: string | null;
  hawkish_count: number;
  dovish_count: number;
  tone: "hawkish" | "dovish" | "neutral";
  source_url: string | null;
}

export interface FedSpeechRecord {
  id: string;
  published_at: string;
  speaker: string;
  title: string;
  location: string | null;
  url: string;
  captured_at?: string;
}

const HAWKISH_TERMS = [
  /inflation remains? (?:somewhat )?elevated/gi,
  /upside risks? to inflation/gi,
  /restrictive/gi,
  /further (?:policy )?(?:firming|tightening)/gi,
  /additional (?:firming|tightening|rate increases?)/gi,
  /higher for longer/gi,
  /persistent inflation/gi,
  /stubborn(?:ly)? (?:high )?inflation/gi,
];

const DOVISH_TERMS = [
  /downside risks? to (?:employment|the labor market|economic activity)/gi,
  /cooling labor market/gi,
  /disinflation/gi,
  /lower(?:ing)? the target range/gi,
  /less restrictive/gi,
  /policy easing|ease policy|easing/gi,
  /accommodative/gi,
  /labor market (?:has )?softened/gi,
];

/**
 * FOMC minutes are released 3 weeks (21 days) after the meeting at 14:00 ET.
 * If that day is a federal holiday, release shifts to the next business day.
 */
export function fomcMinutesReleaseDate(meetingDate: string): string {
  let cursor = DateTime.fromISO(meetingDate, { zone: ZONE }).plus({ days: 21 });
  while (cursor.weekday > 5 || federalHolidays(cursor.year).has(cursor.toISODate()!)) {
    cursor = cursor.plus({ days: 1 });
  }
  return cursor.toISODate()!;
}

export function formatFomcMinutesHeadline(record: Pick<FomcMinutesRecord, "meeting_date" | "tone" | "hawkish_count" | "dovish_count">): string {
  return `FOMC Minutes (${record.meeting_date}): ${record.tone} tone (hawkish ${record.hawkish_count}, dovish ${record.dovish_count})`;
}

export function parseFomcMinutes(meetingDate: string, html: string, url: string): FomcMinutesRecord | null {
  const clean = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#x27;|&rsquo;|&#8217;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();

  if (!/Minutes of the Federal Open Market Committee/i.test(clean)) return null;

  let hawkish = 0;
  for (const pattern of HAWKISH_TERMS) {
    const matches = clean.match(pattern);
    if (matches) hawkish += matches.length;
  }

  let dovish = 0;
  for (const pattern of DOVISH_TERMS) {
    const matches = clean.match(pattern);
    if (matches) dovish += matches.length;
  }

  const tone: "hawkish" | "dovish" | "neutral" =
    hawkish >= dovish + 2 ? "hawkish" : dovish >= hawkish + 2 ? "dovish" : "neutral";

  // Extract the policy-views excerpt if present, otherwise lead summary
  const viewsIdx = clean.search(/Participants['’] Views on Current Conditions|Committee Policy Action/i);
  const start = viewsIdx >= 0 ? viewsIdx : 0;
  const summaryText = clean.slice(start, start + 1200).trim();

  const releaseDate = fomcMinutesReleaseDate(meetingDate);
  const record: FomcMinutesRecord = {
    meeting_date: meetingDate,
    released_at: atNewYork(releaseDate, "14:00").toUTC().toISO(),
    captured_at: new Date().toISOString(),
    minutes_url: url,
    summary_text: summaryText,
    hawkish_count: hawkish,
    dovish_count: dovish,
    tone,
    source_url: url,
  };
  record.headline = formatFomcMinutesHeadline(record);
  return record;
}

export async function fetchFomcMinutesDirect(meetingDate: string, fetchImpl: typeof fetch = fetch): Promise<FomcMinutesRecord | null> {
  const compact = meetingDate.replace(/-/g, "");
  const url = `https://www.federalreserve.gov/monetarypolicy/fomcminutes${compact}.htm`;
  const response = await fetchImpl(url, {
    headers: { "user-agent": USER_AGENT, accept: "text/html", ...NO_CACHE_HEADERS },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const html = await response.text();
  return parseFomcMinutes(meetingDate, html, url);
}

/**
 * Parses https://www.federalreserve.gov/feeds/speeches.xml for Federal Reserve
 * Chair, Vice Chair, and Governor speeches.
 */
export function parseFedSpeechesRss(xml: string): FedSpeechRecord[] {
  const items: FedSpeechRecord[] = [];
  for (const block of xml.split(/<item[\s>]/i).slice(1)) {
    const rawTitle = extractTag(block, "title");
    const link = extractTag(block, "link");
    const pubDate = extractTag(block, "pubDate");
    const description = extractTag(block, "description");
    if (!rawTitle || !link) continue;

    // Fed speech RSS titles typically look like: "Chair Jerome H. Powell, At the Economic Club of New York..."
    // or "Governor Christopher J. Waller: The Economic Outlook"
    const speakerMatch =
      /^((?:Chair|Vice Chair(?: for Supervision)?|Governor)\s+[A-Z][a-zA-Z.\- ]+?)(?:\s*[,:]\s*|\s+[-–]\s+)(.+)$/.exec(rawTitle);
    const speaker = speakerMatch ? speakerMatch[1].trim() : extractSpeakerFromDescription(description) ?? "Federal Reserve";
    const title = speakerMatch ? speakerMatch[2].trim() : rawTitle.trim();

    const parsedDate = pubDate ? new Date(pubDate) : new Date();
    const publishedAt = Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString();

    const locationMatch = /\bAt (?:the )?([^.,<]{3,80})/i.exec(description || rawTitle);
    const location = locationMatch ? locationMatch[1].trim() : null;

    const id = createHash("sha256").update(link).digest("hex").slice(0, 16);
    items.push({
      id,
      published_at: publishedAt,
      speaker,
      title,
      location,
      url: link,
    });
  }
  return items;
}

function extractTag(block: string, tag: string): string {
  const match = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, "i").exec(block);
  return match
    ? match[1]
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#x27;|&rsquo;/gi, "'")
        .trim()
    : "";
}

function extractSpeakerFromDescription(description: string): string | null {
  const match = /\b((?:Chair|Vice Chair(?: for Supervision)?|Governor)\s+[A-Z][a-z]+(?:\s+[A-Z]\.)?\s+[A-Z][a-z]+)\b/.exec(description);
  return match ? match[1] : null;
}

export async function fetchFedSpeeches(fetchImpl: typeof fetch = fetch): Promise<FedSpeechRecord[]> {
  const url = "https://www.federalreserve.gov/feeds/speeches.xml";
  const response = await fetchImpl(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/xml,text/xml,*/*", ...NO_CACHE_HEADERS },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Fed speeches RSS failed (${response.status})`);
  return parseFedSpeechesRss(await response.text());
}

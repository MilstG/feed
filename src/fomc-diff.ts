import { roundTo } from "./domain.js";
import type { SepMedians } from "./parsers.js";

export interface FomcStatementDiff {
  prior_meeting_date: string;
  added_sentences: string[];
  removed_sentences: string[];
  unchanged_count: number;
}

export interface SepDeltas {
  prior_meeting_date: string;
  deltas: Record<string, Record<string, number | null>>;
}

export function extractFomcStatementText(html: string): string {
  const articleMatch =
    /<div[^>]*id="article"[^>]*>([\s\S]*?)<\/div>\s*(?:<div[^>]*class="[^"]*clear|<\/div>)/i.exec(html) ??
    /<div[^>]*class="[^"]*col-xs-12 col-sm-8 col-md-8[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const scope = articleMatch?.[1] ?? html;
  const paragraphs = [...scope.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((m) => cleanHtml(m[1]))
    .filter((p) => p.length > 20 && !/^for release at\b/i.test(p) && !/^share$/i.test(p) && !/^implementation note/i.test(p));
  if (paragraphs.length > 0) return paragraphs.join("\n\n");
  return cleanHtml(scope);
}

function cleanHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&rsquo;|&#8217;/gi, "'")
    .replace(/&ldquo;|&rdquo;|&#8220;|&#8221;/gi, '"')
    .replace(/&ndash;|&#8211;/gi, "-")
    .replace(/&mdash;|&#8212;/gi, " - ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function splitSentences(text: string): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    const next = normalized[i + 1] ?? "";
    if (next && !/\s/.test(next)) continue;
    const prev = normalized[i - 1] ?? "";
    const beforePrev = normalized[i - 2] ?? " ";
    // Skip initials like "W." or "U.S."
    if (ch === "." && /^[A-Za-z]$/.test(prev) && (/[\s.]/.test(beforePrev) || i === 1)) continue;
    // Skip common abbreviations
    const sliceBefore = normalized.slice(Math.max(0, i - 6), i + 1);
    if (/(?:Mr|Ms|Dr|St|Jr|Sr|vs|Inc|Gov|Sen|Rep|Jan|Feb|Mar|Apr|Aug|Sep|Oct|Nov|Dec)\.$/i.test(sliceBefore)) continue;
    const sentence = normalized.slice(start, i + 1).trim();
    if (sentence) sentences.push(sentence);
    start = i + 1;
  }
  const tail = normalized.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

export function diffFomcStatements(
  priorMeetingDate: string,
  priorText: string,
  currentText: string,
): FomcStatementDiff {
  const priorSentences = splitSentences(priorText);
  const currentSentences = splitSentences(currentText);
  const priorSet = new Set(priorSentences.map(normalizeForDiff));
  const currentSet = new Set(currentSentences.map(normalizeForDiff));

  const added_sentences = currentSentences.filter((s) => !priorSet.has(normalizeForDiff(s)));
  const removed_sentences = priorSentences.filter((s) => !currentSet.has(normalizeForDiff(s)));
  const unchanged_count = currentSentences.length - added_sentences.length;

  return {
    prior_meeting_date: priorMeetingDate,
    added_sentences,
    removed_sentences,
    unchanged_count,
  };
}

function normalizeForDiff(sentence: string): string {
  return sentence.toLowerCase().replace(/\s+/g, " ").trim();
}

export function computeSepDeltas(
  priorMeetingDate: string,
  priorSep: SepMedians | null | undefined,
  currentSep: SepMedians | null | undefined,
): SepDeltas | null {
  if (!priorSep?.medians || !currentSep?.medians) return null;
  const deltas: Record<string, Record<string, number | null>> = {};
  let hasAny = false;
  for (const [variable, currentRow] of Object.entries(currentSep.medians)) {
    const priorRow = priorSep.medians[variable];
    if (!priorRow) continue;
    const varDeltas: Record<string, number | null> = {};
    for (const [year, currVal] of Object.entries(currentRow)) {
      const prevVal = priorRow[year];
      if (currVal != null && prevVal != null) {
        varDeltas[year] = roundTo(currVal - prevVal, 2);
        hasAny = true;
      } else {
        varDeltas[year] = null;
      }
    }
    if (Object.keys(varDeltas).length) deltas[variable] = varDeltas;
  }
  return hasAny ? { prior_meeting_date: priorMeetingDate, deltas } : null;
}

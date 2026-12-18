import { EventEmitter } from "node:events";
import type { FedSpeechRecord, FomcMinutesRecord } from "./fed-extra.js";
import type { FomcRecord, PrintRecord } from "./store.js";
import type { TreasuryAuctionRecord } from "./treasury.js";

export interface FeedEvent {
  id?: string;
  seq?: number;
  type: "print" | "fomc" | "fomc_minutes" | "speech" | "treasury_auction";
  release?: string;
  period?: string;
  meeting_date?: string;
  speech_id?: string;
  cusip?: string;
  created: boolean;
  at: string;
  headline?: string;
  source?: string;
  lag_ms?: number | null;
  print?: PrintRecord;
  fomc?: FomcRecord;
  fomc_minutes?: FomcMinutesRecord;
  speech?: FedSpeechRecord;
  treasury_auction?: TreasuryAuctionRecord;
}

export const feedEvents = new EventEmitter();
feedEvents.setMaxListeners(100);

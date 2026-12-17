import { EventEmitter } from "node:events";
import type { FedSpeechRecord, FomcMinutesRecord } from "./fed-extra.js";
import type { FomcRecord, PrintRecord } from "./store.js";

export interface FeedEvent {
  type: "print" | "fomc" | "fomc_minutes" | "speech";
  release?: string;
  period?: string;
  meeting_date?: string;
  speech_id?: string;
  created: boolean;
  at: string;
  headline?: string;
  source?: string;
  lag_ms?: number | null;
  print?: PrintRecord;
  fomc?: FomcRecord;
  fomc_minutes?: FomcMinutesRecord;
  speech?: FedSpeechRecord;
}

export const feedEvents = new EventEmitter();
feedEvents.setMaxListeners(100);

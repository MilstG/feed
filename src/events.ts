import { EventEmitter } from "node:events";
import type { FomcRecord, PrintRecord } from "./store.js";

export interface FeedEvent {
  type: "print" | "fomc";
  release?: string;
  period?: string;
  meeting_date?: string;
  created: boolean;
  at: string;
  headline?: string;
  source?: string;
  lag_ms?: number | null;
  print?: PrintRecord;
  fomc?: FomcRecord;
}

export const feedEvents = new EventEmitter();
feedEvents.setMaxListeners(100);

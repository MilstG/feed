import { EventEmitter } from "node:events";

export interface FeedEvent {
  type: "print" | "fomc";
  release?: string;
  period?: string;
  meeting_date?: string;
  created: boolean;
  at: string;
}

export const feedEvents = new EventEmitter();
feedEvents.setMaxListeners(100);

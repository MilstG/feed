import { getConfig } from "./config.js";
import { openDatabase } from "./db.js";
import { feedEvents } from "./events.js";
import { startScheduler } from "./scheduler.js";
import { buildServer, deliverWebhooks } from "./server.js";
import { seedIfEmpty } from "./store.js";

process.on("unhandledRejection", (error) => {
  console.error("unhandled rejection:", error instanceof Error ? error.message : error);
});

const config = getConfig();
const db = await openDatabase().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`database connection failed: ${message}`);
  console.error("On Railway, DATABASE_URL must be a reference to the Postgres service.");
  process.exit(1);
});
feedEvents.on("event", (event) => {
  void deliverWebhooks(db, getConfig().webhookSecret, event, { durable: true }).catch((error: unknown) => {
    console.error("webhook delivery failed:", error instanceof Error ? error.message : error);
  });
});
const app = buildServer(db);
let stop = () => {};
const shutdown = async () => {
  stop();
  await app.close();
  await db.close();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
await app.listen({ port: config.port, host: "0.0.0.0" });
console.log(`macro feed listening on :${config.port}`);
console.log(config.databaseUrl ? "database: postgres" : "database: local file, DATABASE_URL is missing");
await seedIfEmpty(db).catch((error: unknown) => {
  console.error("seed failed:", error instanceof Error ? error.message : error);
});
stop = startScheduler(db, config);

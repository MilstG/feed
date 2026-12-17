import { getConfig } from "./config.js";
import { openDatabase } from "./db.js";
import { feedEvents } from "./events.js";
import { startScheduler } from "./scheduler.js";
import { buildServer, deliverWebhooks } from "./server.js";
import { seedIfEmpty } from "./store.js";

const config = getConfig();
const db = await openDatabase();
await seedIfEmpty(db);
feedEvents.on("event", (event) => {
  void deliverWebhooks(db, getConfig().webhookSecret, event);
});
const app = buildServer(db);
const stop = startScheduler(db, config);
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

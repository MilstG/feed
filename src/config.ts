export interface AppConfig {
  port: number;
  apiKey: string;
  adminApiKey: string;
  webhookSecret: string;
  opsWebhookUrl: string;
  blsApiKey: string;
  beaApiKey: string;
  censusApiKey: string;
  fredApiKey: string;
  tradingEconomicsApiKey: string;
  pollIntervalMs: number;
  burstIntervalMs: number;
  pollWindowMinutes: number;
  rateLimitPerMin: number;
  databaseUrl: string;
  macroFilingsUrl: string;
}

function read(name: string): string {
  return process.env[name]?.trim() ?? "";
}

export function getConfig(): AppConfig {
  const windowMinutes = Number(read("POLL_WINDOW_MINUTES") || "30");
  const interval = Number(read("POLL_INTERVAL_MS") || "25000");
  const burst = Number(read("BURST_INTERVAL_MS") || "1000");
  const rateLimit = Number(read("RATE_LIMIT_PER_MIN") || "180");
  const rawMacroFilings = read("MACRO_FILINGS_URL");
  const macroFilingsUrl =
    rawMacroFilings.toLowerCase() === "off" || rawMacroFilings === "0"
      ? ""
      : (rawMacroFilings || "https://macro.ts9.tools").replace(/\/+$/, "");
  return {
    port: Number(read("PORT") || "8080"),
    apiKey: read("MACRO_API_KEY"),
    adminApiKey: read("MACRO_ADMIN_API_KEY"),
    webhookSecret: read("MACRO_WEBHOOK_SECRET"),
    opsWebhookUrl: read("OPS_WEBHOOK_URL"),
    blsApiKey: read("BLS_API_KEY"),
    beaApiKey: read("BEA_API_KEY"),
    censusApiKey: read("CENSUS_API_KEY"),
    fredApiKey: read("FRED_API_KEY"),
    tradingEconomicsApiKey: read("TRADING_ECONOMICS_API_KEY"),
    pollIntervalMs: Number.isFinite(interval) && interval >= 500 ? interval : 25_000,
    burstIntervalMs: Number.isFinite(burst) && burst >= 500 ? burst : 1_000,
    pollWindowMinutes: Number.isFinite(windowMinutes) && windowMinutes > 0 ? windowMinutes : 30,
    rateLimitPerMin: Number.isFinite(rateLimit) && rateLimit >= 10 ? rateLimit : 180,
    databaseUrl: read("DATABASE_URL"),
    macroFilingsUrl,
  };
}

export function redact(value: string): string {
  return value.replace(
    /([?&](?:registrationkey|UserID|api_key|apiKey|key|c)=)[^&\s]+/gi,
    "$1***",
  );
}

import { setDefaultResultOrder } from "node:dns";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

setDefaultResultOrder("ipv4first");

export function appRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..");
}

export type QueryFn = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export interface Db {
  query: QueryFn;
  tx<T>(fn: (query: QueryFn) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const cache = globalThis as unknown as { pool?: pg.Pool; local?: Promise<PGlite> };

export function postgresPoolConfig(url: string): pg.PoolConfig {
  let hostname = "";
  let sslmode: string | null = null;
  let connectionString = url;
  try {
    const parsed = new URL(url);
    hostname = parsed.hostname.replace(/^\[|\]$/g, "");
    sslmode = parsed.searchParams.get("sslmode")?.toLowerCase() ?? null;
    parsed.searchParams.delete("sslmode");
    connectionString = parsed.toString();
  } catch {
    connectionString = url;
  }
  const internal =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname.endsWith(".internal");
  const ssl: false | { rejectUnauthorized: false } =
    sslmode === "disable" || (sslmode == null && internal) ? false : { rejectUnauthorized: false };
  return { connectionString, max: 5, connectionTimeoutMillis: 8_000, ssl };
}

export async function openDatabase(options?: { memory?: boolean }): Promise<Db> {
  const url = options?.memory ? "" : process.env.DATABASE_URL?.trim() ?? "";
  if (url) {
    const db = openPostgres(url);
    try {
      await waitForPostgres(db);
      await migrate(db.query);
      return db;
    } catch (error) {
      await db.close();
      throw error;
    }
  }
  const local = await openLocal(options?.memory === true);
  return {
    query: async <T>(text: string, params: unknown[] = []) => (await local.query(text, params)).rows as T[],
    tx: (fn) =>
      local.transaction(async (tx) =>
        fn(async <T>(text: string, params: unknown[] = []) => (await tx.query(text, params)).rows as T[]),
      ),
    close: async () => {
      if (options?.memory) await local.close();
    },
  };
}

function openPostgres(url: string): Db {
  cache.pool ??= new pg.Pool(postgresPoolConfig(url));
  const pool = cache.pool;
  const query: QueryFn = async <T>(text: string, params: unknown[] = []) => (await pool.query(text, params)).rows as T[];
  return {
    query,
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await fn(async <T>(text: string, params: unknown[] = []) => (await client.query(text, params)).rows as T[]);
        await client.query("commit");
        return result;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },
    close: async () => {
      await pool.end();
      cache.pool = undefined;
    },
  };
}

async function waitForPostgres(db: Db): Promise<void> {
  let last: unknown;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await db.query("select 1 as ok");
      return;
    } catch (error) {
      last = error;
      if (!retryableConnectionError(error) || attempt === 5) break;
      console.error(`database not ready (attempt ${attempt}): ${errorText(error)}`);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
  throw new Error(`database connection failed: ${errorText(last)}`);
}

function retryableConnectionError(error: unknown): boolean {
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
  return ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "ECONNRESET", "ENETUNREACH", "57P03"].includes(code);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function openLocal(memory: boolean): Promise<PGlite> {
  if (memory) return startPglite(undefined);
  cache.local ??= startPglite(".pglite");
  return cache.local;
}

async function startPglite(path: string | undefined): Promise<PGlite> {
  const db = new PGlite(path);
  try {
    await migrate(async <T>(text: string, params: unknown[] = []) => (await db.query(text, params)).rows as T[]);
    return db;
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}

export async function migrate(query: QueryFn): Promise<void> {
  await query(
    "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  const done = new Set(
    (await query<{ name: string }>("select name from schema_migrations")).map((row) => row.name),
  );
  const directory = join(appRoot(), "migrations");
  const files = (await readdir(directory).catch(() => [])).filter((file) => file.endsWith(".sql")).sort();
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(join(directory, file), "utf8");
    const statements = sql
      .split(/;\s*(?:\n|$)/)
      .map((statement) => statement.trim())
      .filter((statement) => statement && !statement.startsWith("--"));
    for (const statement of statements) {
      if (/schema_migrations/i.test(statement) && /create table/i.test(statement)) continue;
      await query(statement);
    }
    await query("insert into schema_migrations (name) values ($1) on conflict (name) do nothing", [file]);
  }
}

import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

export type QueryFn = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export interface Db {
  query: QueryFn;
  tx<T>(fn: (query: QueryFn) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const cache = globalThis as unknown as { pool?: pg.Pool; local?: Promise<PGlite>; migrated?: Promise<void> };

export async function openDatabase(options?: { memory?: boolean }): Promise<Db> {
  const url = options?.memory ? "" : process.env.DATABASE_URL?.trim() ?? "";
  if (url) {
    const db = openPostgres(url);
    cache.migrated ??= migrate(db.query);
    try {
      await cache.migrated;
    } catch (error) {
      cache.migrated = undefined;
      throw error;
    }
    return db;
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
  cache.pool ??= new pg.Pool({ connectionString: url, max: 5 });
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
      cache.migrated = undefined;
    },
  };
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
  const files = (await readdir("migrations").catch(() => [])).filter((file) => file.endsWith(".sql")).sort();
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(`migrations/${file}`, "utf8");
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

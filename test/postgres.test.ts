import { afterAll, describe, expect, it } from "vitest";
import { openDatabase, postgresPoolConfig, type Db } from "../src/db.js";
import { seedIfEmpty } from "../src/store.js";

describe("postgres connection", () => {
  it("turns Railway sslmode=require into unverified TLS and leaves private hosts plain", () => {
    const local = postgresPoolConfig("postgres://postgres:postgres@127.0.0.1:5432/macrofeed");
    expect(local.ssl).toBe(false);
    expect(local.connectionString).not.toContain("sslmode");

    const internal = postgresPoolConfig("postgresql://postgres:secret@postgres.railway.internal:5432/railway?sslmode=require");
    expect(internal.ssl).toEqual({ rejectUnauthorized: false });
    expect(internal.connectionString).not.toContain("sslmode");

    const pub = postgresPoolConfig("postgresql://postgres:secret@roundhouse.proxy.rlwy.net:12345/railway?sslmode=require");
    expect(pub.ssl).toEqual({ rejectUnauthorized: false });
    expect(pub.connectionString).not.toContain("sslmode");
  });
});

const databaseUrl = process.env.TEST_DATABASE_URL ?? "";

describe.skipIf(!databaseUrl)("postgres migrations", () => {
  let db: Db;

  afterAll(async () => {
    await db?.close();
    delete process.env.DATABASE_URL;
  });

  it("creates the tables and loads the seed", async () => {
    process.env.DATABASE_URL = databaseUrl;
    db = await openDatabase();
    await seedIfEmpty(db);
    const rows = await db.query<{ count: string }>("select count(*)::text as count from release_prints");
    expect(Number(rows[0]?.count ?? 0)).toBeGreaterThan(0);
    const fomc = await db.query<{ meeting_date: string }>("select meeting_date from fomc_decisions where meeting_date = '2026-12-09'");
    expect(fomc[0]?.meeting_date).toBe("2026-12-09");
  }, 60_000);
});

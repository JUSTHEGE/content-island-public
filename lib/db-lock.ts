import type { PoolClient } from "pg";

/** A failed unlock must never return a potentially locked session to the pool. */
export async function releaseLockedClient(client: Pick<PoolClient, "query" | "release">, sql?: string, values: unknown[] = []) {
  try {
    if (sql) await client.query(sql, values);
  } catch (error) {
    client.release(true);
    throw error;
  }
  client.release();
}

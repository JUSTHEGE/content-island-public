// Public test adapter. Production schema, credentials and connection logic are excluded.
import { Pool } from 'pg';
export function databaseConnectionString() {
  const source = process.env.ISLAND_TEST_DATABASE_URL;
  if (!source) throw new Error('Set ISLAND_TEST_DATABASE_URL for the optional isolated PostgreSQL test');
  const url = new URL(source);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
       !['localhost','127.0.0.1'].includes(url.hostname) || url.search || url.pathname !== '/island_scoring_cache_test') {
    throw new Error('Only a dedicated local island_scoring_cache_test database is supported');
  }
  return source;
}
let pool: Pool | undefined;
export function getDb() { return pool ??= new Pool({connectionString: databaseConnectionString()}); }
export function query(sql: string, params?: unknown[]) { return getDb().query(sql, params); }
let schema: Promise<unknown> | undefined;
export async function ensureSchema() {
  await (schema ??= query('CREATE TABLE IF NOT EXISTS material_analysis_cache (rubric_version text, fingerprint text, analysis jsonb NOT NULL, analysis_model text, PRIMARY KEY(rubric_version,fingerprint))'));
}

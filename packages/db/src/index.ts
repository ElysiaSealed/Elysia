import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'

export * from './schema'
export { schema }

/** Direct or session connection (not the transaction pooler) so it suits long-running processes. */
export function createDb(url: string) {
  // Supabase session pooler has a small connection limit shared by the indexer, worker and api: 3 services x 10 connections
  // exhausts it (ECHECKOUTTIMEOUT). The per-process limit can be set with DB_POOL_MAX.
  const max = Number(process.env.DB_POOL_MAX)
  const client = postgres(url, { max: Number.isInteger(max) && max > 0 ? max : 4 })
  return { db: drizzle(client, { schema }), client }
}

/** Size of the whole database in bytes. The Supabase free plan allows 500 MB and goes read-only above it, so services watch this. */
export async function databaseSizeBytes(db: ReturnType<typeof createDb>['db']): Promise<number> {
  const rows = (await db.execute(sql`select pg_database_size(current_database())::text as bytes`)) as unknown as Array<{ bytes: string }>
  return Number(rows[0]?.bytes ?? 0)
}

import { neon, type NeonQueryFunction } from "@neondatabase/serverless";

export type Row = Record<string, unknown>;

export interface Db {
  query<T extends Row = Row>(text: string, params?: unknown[]): Promise<T[]>;
}

let cached: Db | undefined;
let cachedUrl: string | undefined;

export function createNeonDb(databaseUrl: string): Db {
  const sql: NeonQueryFunction<false, false> = neon(databaseUrl);
  return {
    async query<T extends Row>(text: string, params: unknown[] = []): Promise<T[]> {
      const rows = await sql.query(text, params);
      return rows as T[];
    },
  };
}

export function getDb(): Db {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set");
  }
  if (!cached || cachedUrl !== url) {
    cached = createNeonDb(url);
    cachedUrl = url;
  }
  return cached;
}

export function tryGetDb(): Db | null {
  if (!process.env.DATABASE_URL) return null;
  return getDb();
}

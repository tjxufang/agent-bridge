import { readFile } from "node:fs/promises";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Db, Row } from "@/lib/db";
import { splitSql } from "../scripts/sql-split.mjs";

export async function createTestDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const pg = new PGlite();
  const sql = await readFile(path.join(process.cwd(), "db/migrations/001_init.sql"), "utf8");
  for (const statement of splitSql(sql)) {
    await pg.exec(statement);
  }
  const db: Db = {
    async query<T extends Row>(text: string, params: unknown[] = []): Promise<T[]> {
      const result = await pg.query<T>(text, params);
      return result.rows;
    },
  };
  return { db, close: () => pg.close() };
}

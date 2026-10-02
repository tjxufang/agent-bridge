import { neon } from "@neondatabase/serverless";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { splitSql } from "./sql-split.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function safeError(err) {
  const message = err instanceof Error ? err.message : String(err);
  return message
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "postgresql://[redacted]")
    .replace(/brg_[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/inv_[A-Za-z0-9_-]+/g, "[redacted]");
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set. Refusing to migrate.");
  process.exit(1);
}

const sql = neon(databaseUrl);

try {
  await sql.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`,
  );

  const dir = path.join(root, "db", "migrations");
  const files = (await readdir(dir))
    .filter((name) => name.endsWith(".sql"))
    .sort();

  const appliedRows = await sql.query(`SELECT id FROM schema_migrations`);
  const applied = new Set(appliedRows.map((row) => row.id));

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`skip ${file}`);
      continue;
    }
    const raw = await readFile(path.join(dir, file), "utf8");
    const statements = splitSql(raw);
    for (const statement of statements) {
      await sql.query(statement);
    }
    await sql.query(`INSERT INTO schema_migrations (id) VALUES ($1)`, [file]);
    console.log(`applied ${file} (${statements.length} statements)`);
  }
} catch (err) {
  console.error(`migration failed: ${safeError(err)}`);
  process.exit(1);
}

import { responseSkippedDatabase } from "@/lib/bridge/inbox-cache";
import { scheduleWebhookSweep } from "@/lib/bridge/webhook";
import { getDb, type Db } from "@/lib/db";
import { jsonError } from "@/lib/http";
import { logEvent } from "@/lib/log";

export async function handle(fn: (db: Db) => Promise<Response>): Promise<Response> {
  if (!process.env.DATABASE_URL) {
    return jsonError(503, "unavailable", "DATABASE_URL is not set");
  }
  try {
    const response = await fn(getDb());
    if (!responseSkippedDatabase(response)) scheduleWebhookSweep(getDb());
    return response;
  } catch (err) {
    logEvent("request.failed", { error: err instanceof Error ? err.name : "Error" });
    return jsonError(500, "internal", "Internal error");
  }
}

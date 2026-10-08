import { handle } from "@/lib/api";
import { getWebhookSweep } from "@/lib/bridge/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return handle((db) => getWebhookSweep(request, db));
}

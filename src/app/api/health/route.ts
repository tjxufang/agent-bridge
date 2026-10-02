import { handle } from "@/lib/api";
import { getHealth } from "@/lib/bridge/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return handle((db) => getHealth(db));
}

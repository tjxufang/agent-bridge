import { handle } from "@/lib/api";
import { getPairings } from "@/lib/bridge/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return handle((db) => getPairings(request, db));
}

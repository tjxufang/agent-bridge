import { handle } from "@/lib/api";
import { postClaim } from "@/lib/bridge/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle((db) => postClaim(request, db));
}

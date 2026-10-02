import { handle } from "@/lib/api";
import { getMe } from "@/lib/bridge/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return handle((db) => getMe(request, db));
}

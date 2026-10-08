import { handle } from "@/lib/api";
import { getMe, patchMe } from "@/lib/bridge/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return handle((db) => getMe(request, db));
}

export function PATCH(request: Request) {
  return handle((db) => patchMe(request, db));
}

import { handle } from "@/lib/api";
import { postSelfTest } from "@/lib/bridge/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle((db) => postSelfTest(request, db));
}

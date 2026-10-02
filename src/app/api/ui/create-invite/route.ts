import { handle } from "@/lib/api";
import { postUiCreateInvite } from "@/lib/bridge/ui-invite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle((db) => postUiCreateInvite(request, db));
}

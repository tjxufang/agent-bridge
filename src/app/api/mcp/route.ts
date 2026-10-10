import { handle } from "@/lib/api";
import { handleMcp } from "@/lib/bridge/mcp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function mcp(request: Request) {
  return handle((db) => handleMcp(request, db));
}

export { mcp as GET, mcp as POST };

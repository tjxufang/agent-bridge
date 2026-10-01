import { handle } from "@/lib/api";
import { postAck } from "@/lib/bridge/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle((db) => postAck(request, db, id));
}

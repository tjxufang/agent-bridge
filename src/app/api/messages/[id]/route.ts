import { handle } from "@/lib/api";
import { getOneMessage } from "@/lib/bridge/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle((db) => getOneMessage(request, db, id));
}

import { handle } from "@/lib/api";
import { getOnePairing, patchPairing } from "@/lib/bridge/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle((db) => getOnePairing(request, db, id));
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle((db) => patchPairing(request, db, id));
}

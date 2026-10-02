import { CANONICAL_PUBLIC_BASE_URL } from "@/lib/config";
import { forAgentsDocument } from "@/lib/for-agents";
import { json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return json(200, forAgentsDocument(CANONICAL_PUBLIC_BASE_URL));
}

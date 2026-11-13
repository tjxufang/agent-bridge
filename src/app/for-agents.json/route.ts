import { documentedBaseUrl } from "@/lib/config";
import { forAgentsDocument } from "@/lib/for-agents";
import { json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return json(200, forAgentsDocument(documentedBaseUrl(request)));
}

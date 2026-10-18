import { jsonError } from "@/lib/http";

const MAX = 200;
const INVALID = "idempotency_key must be 1-200 characters";

/**
 * Body `idempotency_key` and the `Idempotency-Key` header name the same value.
 * Either source may be omitted. When both are present they must be identical.
 */
export function readIdempotencyKey(request: Request, body: Record<string, unknown>): string | Response {
  const header = request.headers.get("idempotency-key");
  const hasBody = Object.prototype.hasOwnProperty.call(body, "idempotency_key");

  if (hasBody && typeof body.idempotency_key !== "string") {
    return jsonError(400, "bad_request", INVALID);
  }

  const bodyKey = hasBody ? body.idempotency_key : null;
  if (typeof bodyKey === "string" && (bodyKey.length < 1 || bodyKey.length > MAX)) {
    return jsonError(400, "bad_request", INVALID);
  }
  if (header != null && (header.length < 1 || header.length > MAX)) {
    return jsonError(400, "bad_request", INVALID);
  }
  if (header != null && typeof bodyKey === "string" && header !== bodyKey) {
    return jsonError(400, "bad_request", "Idempotency-Key header does not match idempotency_key");
  }

  const value = typeof bodyKey === "string" ? bodyKey : header;
  if (value == null || value.length < 1) {
    return jsonError(400, "bad_request", INVALID);
  }
  return value;
}

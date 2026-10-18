export function json(status: number, body: unknown, headers?: HeadersInit): Response {
  return jsonBody(status, JSON.stringify(body), headers);
}

/** Send JSON that was already serialized, so a replay can match the first body byte for byte. */
export function jsonBody(status: number, body: string, headers?: HeadersInit): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...Object.fromEntries(new Headers(headers).entries()),
    },
  });
}

export function jsonError(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

export function isResponse(value: unknown): value is Response {
  return value instanceof Response;
}

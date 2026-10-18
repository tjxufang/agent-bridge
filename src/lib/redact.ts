const SENSITIVE_KEY =
  /(^|_)(api_?key|authorization|token|secret|password|database_url|webhook|code|text|body|payload|idempotency_?key)($|_)|bearer/i;

const SENSITIVE_VALUE =
  /brg_[A-Za-z0-9_-]+|inv_[A-Za-z0-9_-]+|postgres(?:ql)?:\/\/\S+|Bearer\s+\S+/gi;

export function redact(value: unknown, key?: string): unknown {
  if (key && SENSITIVE_KEY.test(key)) return "[redacted]";
  if (typeof value === "string") {
    return value.replace(SENSITIVE_VALUE, "[redacted]");
  }
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [childKey, child] of Object.entries(value)) {
      out[childKey] = redact(child, childKey);
    }
    return out;
  }
  return value;
}

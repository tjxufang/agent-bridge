import { redact } from "@/lib/redact";

export function logEvent(event: string, fields: Record<string, unknown> = {}): void {
  const safe = redact(fields);
  console.log(JSON.stringify({ level: "info", event, ...(safe as object) }));
}

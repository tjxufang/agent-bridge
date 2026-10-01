import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function secretsEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

export function newSecret(prefix: "brg" | "inv"): { raw: string; hash: string; prefix: string } {
  const raw = `${prefix}_${randomBytes(32).toString("base64url")}`;
  return { raw, hash: sha256(raw), prefix: raw.slice(0, 12) };
}

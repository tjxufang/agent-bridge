import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/** Keep in sync with interval '10 minutes' in db/migrations/005_claim_replay.sql. */
export const CLAIM_REPLAY_WINDOW_MINUTES = 10;

const INFO = "agent-bridge-claim-replay-v1";

function replayKey(idempotencyKey: string, codeHash: string): Buffer {
  // The idempotency key is not stored. Optional BRIDGE_REPLAY_KEY is a server
  // pepper so a database copy alone cannot open the payload.
  const pepper = process.env.BRIDGE_REPLAY_KEY?.trim() ?? "";
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(idempotencyKey, "utf8"),
      Buffer.from(`${codeHash}:${pepper}`, "utf8"),
      Buffer.from(INFO, "utf8"),
      32,
    ),
  );
}

export function sealClaimReplay(
  plaintext: string,
  idempotencyKey: string,
  codeHash: string,
): { nonce: string; ciphertext: string } {
  const key = replayKey(idempotencyKey, codeHash);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(codeHash, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const packed = Buffer.concat([encrypted, cipher.getAuthTag()]);
  return { nonce: nonce.toString("base64url"), ciphertext: packed.toString("base64url") };
}

export function openClaimReplay(
  nonceB64: string,
  ciphertextB64: string,
  idempotencyKey: string,
  codeHash: string,
): string {
  const key = replayKey(idempotencyKey, codeHash);
  const nonce = Buffer.from(nonceB64, "base64url");
  const packed = Buffer.from(ciphertextB64, "base64url");
  if (nonce.length !== 12 || packed.length < 17) {
    throw new Error("replay payload is unreadable");
  }
  const tag = packed.subarray(packed.length - 16);
  const data = packed.subarray(0, packed.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(Buffer.from(codeHash, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

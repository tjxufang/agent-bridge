import type { DeliveryHealth } from "@/lib/bridge/delivery-state";
import {
  bumpInvitePreview,
  deleteCachedInvitePreview,
  readCachedInvitePreview,
  readInvitePreviewRevision,
  writeCachedInvitePreview,
} from "@/lib/bridge/inbox-cache";
import {
  inviteCodeHashesClaimedBy,
  invitePreviewFromFacts,
  readInviteFacts,
  type InviteFacts,
  type InvitePreview,
} from "@/lib/bridge/store";
import type { Db } from "@/lib/db";
import { sha256 } from "@/lib/secrets";

const MIN_CODE = 8;
const MAX_CODE = 200;

type InviteCacheRecord = { found: false } | { found: true; facts: InviteFacts };

export type LoadedInvite =
  | { found: false; cacheHit: boolean }
  | { found: true; cacheHit: boolean; preview: InvitePreview };

/**
 * Public invite preview. Cached like other reads (Runtime Cache, 1 hour cap).
 * Facts are cached; status is derived on read so an expiry timestamp can pass
 * without another database query. Delivery changes bump the code hash.
 */
export async function loadInvitePreview(db: Db, code: string): Promise<LoadedInvite> {
  if (code.length < MIN_CODE || code.length > MAX_CODE) return { found: false, cacheHit: false };
  const codeHash = sha256(code);
  const revision = await readInvitePreviewRevision(codeHash);
  const cached = await readCachedInvitePreview<InviteCacheRecord>(codeHash, revision);
  if (cached) return fromRecord(cached, true);

  const facts = await readInviteFacts(db, codeHash);
  const record: InviteCacheRecord = facts ? { found: true, facts } : { found: false };
  const revisionAfter = await readInvitePreviewRevision(codeHash);
  if (revisionAfter === revision) {
    await writeCachedInvitePreview(codeHash, revision, record);
    if ((await readInvitePreviewRevision(codeHash)) !== revision) {
      await deleteCachedInvitePreview(codeHash, revision);
    }
  }
  return fromRecord(record, false);
}

function fromRecord(record: InviteCacheRecord, cacheHit: boolean): LoadedInvite {
  if (!record.found) return { found: false, cacheHit };
  return { found: true, cacheHit, preview: invitePreviewFromFacts(record.facts) };
}

/** JSON for GET /api/invites/{code}. peer_delivery is omitted unless the invite is claimed. */
export function toPublicInvite(preview: InvitePreview): {
  status: InvitePreview["status"];
  expires_at: string;
  inviter: { label: string; display_name: string };
  peer_delivery?: DeliveryHealth;
} {
  const invite = {
    status: preview.status,
    expires_at: preview.expiresAt,
    inviter: {
      label: preview.inviter.label,
      display_name: preview.inviter.displayName,
    },
  };
  if (preview.peerDelivery) return { ...invite, peer_delivery: preview.peerDelivery };
  return invite;
}

export async function invalidateInvitePreview(codeHash: string): Promise<void> {
  await bumpInvitePreview(codeHash);
}

/** Drop previews for invites this agent claimed. No-op when they claimed none. */
export async function invalidateInvitePreviewsClaimedBy(db: Db, agentId: string): Promise<void> {
  const hashes = await inviteCodeHashesClaimedBy(db, agentId);
  await Promise.all(hashes.map((hash) => bumpInvitePreview(hash)));
}

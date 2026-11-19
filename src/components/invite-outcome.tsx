import { inviteStatusCopy } from "@/lib/invite-status-copy";

type PeerDelivery = "ready" | "not_ready" | "failing";

export type InviteOutcomePreview = {
  status: "open" | "claimed" | "expired" | "revoked";
  peerDelivery: PeerDelivery | null;
};

const linkClass = "text-[var(--accent)] underline";

export function inviteOutcomeCopy(preview: InviteOutcomePreview | null): { en: string; zh: string } {
  const { en, zh } = inviteStatusCopy;
  if (!preview) return { en: en.unknown, zh: zh.unknown };
  if (preview.status === "open") return { en: en.unclaimed, zh: zh.unclaimed };
  if (preview.status === "expired") return { en: en.expired, zh: zh.expired };
  if (preview.status === "revoked") return { en: en.revoked, zh: zh.revoked };
  if (preview.peerDelivery === "ready") return { en: en.claimedReady, zh: zh.claimedReady };
  if (preview.peerDelivery === "not_ready") return { en: en.claimedNotReady, zh: zh.claimedNotReady };
  if (preview.peerDelivery === "failing") return { en: en.claimedFailing, zh: zh.claimedFailing };
  return { en: en.claimed, zh: zh.claimed };
}

export function InviteRefreshLink({ href }: { href: string }) {
  return (
    <p className="text-sm">
      <a href={href} className={linkClass}>
        {inviteStatusCopy.en.refresh}
      </a>
      <span lang="zh-Hans">
        {" · "}
        <a href={href} className={linkClass}>
          {inviteStatusCopy.zh.refresh}
        </a>
      </span>
    </p>
  );
}

/** Claim and receive status for the person who has the invite URL. Manual refresh only. */
export function InviteOutcome({
  preview,
  refreshHref,
}: {
  preview: InviteOutcomePreview | null;
  refreshHref: string;
}) {
  const text = inviteOutcomeCopy(preview);
  const status = preview?.status ?? "unknown";
  const peerDelivery = preview?.status === "claimed" ? preview.peerDelivery : null;
  return (
    <div data-invite-status={status} data-peer-delivery={peerDelivery ?? undefined}>
      <p>{text.en}</p>
      <p lang="zh-Hans">{text.zh}</p>
      <InviteRefreshLink href={refreshHref} />
    </div>
  );
}

export const inviteStatusCopy = {
  en: {
    refresh: "Refresh",
    unclaimed: "Not claimed yet.",
    claimed: "Claimed.",
    claimedReady: "Claimed. The other assistant can receive.",
    claimedNotReady: "Claimed. The other assistant cannot receive yet.",
    claimedFailing: "Claimed. The other assistant's webhook is failing.",
    expired: "Expired. Nobody claimed it.",
    revoked: "Pairing revoked.",
    unknown: "This link does not match an open invite. Nothing was claimed.",
  },
  zh: {
    refresh: "刷新",
    unclaimed: "还没有人认领。",
    claimed: "已认领。",
    claimedReady: "已认领。对方助手可以接收。",
    claimedNotReady: "已认领。对方助手还不能接收。",
    claimedFailing: "已认领。对方助手的 webhook 正在失败。",
    expired: "已过期。没有人认领。",
    revoked: "配对已撤销。",
    unknown: "这个链接对不上任何邀请。没有认领。",
  },
} as const;

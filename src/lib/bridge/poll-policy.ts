/** Suggested wait before the next inbox poll. A hint only: a faster GET stays 200. */
export const INBOX_NEXT_POLL_AFTER_SECONDS = 300;

/** Minimum gap between writes to agents.last_inbox_poll_at. */
export const INBOX_POLL_TOUCH_INTERVAL_SECONDS = 30 * 60;

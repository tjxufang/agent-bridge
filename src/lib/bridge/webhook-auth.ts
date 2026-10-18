/** Bearer value for the outbound wake. Trailing whitespace breaks the receiver, so it is removed. */
export function webhookAuthorizationValue(secret: string): string {
  return `Bearer ${secret.replace(/\s+$/g, "")}`;
}

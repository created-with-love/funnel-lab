/**
 * A fresh W3C `traceparent` for a user action worth following end to end (a checkout, a payment): the API continues
 * this trace through the outbox, the queue and the webhook, so one trace starts at the click. Random ids, no data.
 */
export function newTraceparent(): string {
  const hex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
  return `00-${hex(16)}-${hex(8)}-01`;
}

export const stripeCheckoutLifetimeMs = 35 * 60_000;

export function stripeCheckoutDeadline(deadline: Date, now: Date) {
  // Stripe requires at least 30 minutes. Allow for rounding and request transit.
  const expiresAt = new Date(Math.floor(deadline.getTime() / 1000) * 1000);
  return expiresAt.getTime() - now.getTime() > 30 * 60_000 + 8000 ? expiresAt : null;
}

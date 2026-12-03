/**
 * Viewer-side wallet purchase eligibility for the acquire screen.
 *
 * The server checkout guard is authoritative; this predicate only hides a
 * call-to-action the server would reject. Organization-owned listings stay
 * purchasable by the viewer who authored them: the buyer pays from
 * `user:<id>` while the seller is credited at `org:<organizationId>`.
 */
export interface AcquireWalletListing {
  authorId: string;
  organizationId: string | null;
}

/** True only for a personal listing authored by the viewer. */
export function isOwnPersonalListing(
  listing: AcquireWalletListing,
  actorId: string | null | undefined,
): boolean {
  return Boolean(actorId) && !listing.organizationId && listing.authorId === actorId;
}

export function canPayWithWallet(input: {
  walletEnabled: boolean;
  price: number;
  listing: AcquireWalletListing;
  actorId: string | null | undefined;
}): boolean {
  if (!input.walletEnabled || !(input.price > 0)) return false;
  return !isOwnPersonalListing(input.listing, input.actorId);
}

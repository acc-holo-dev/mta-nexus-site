import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  canPayWithWallet,
  isOwnPersonalListing,
} from "../../src/features/commerce/acquire-wallet-eligibility";
import { WalletPaymentService } from "../../src/lib/services/commerce/wallet-payment-service";

// AUD-40 exercises the service with in-memory repository doubles. A full mock
// keeps the import graph away from the real Postgres client so this file stays
// in the `unit` project.
vi.mock("@nexus/db", () => ({
  accountEmailEnrollmentRepository: {},
  accountPasswordResetRepository: {},
  accountRecoveryAbuseLimitRepository: {},
  authRepository: {},
  buildRepository: {},
  getPinnedAccountMailProducerCipher: () => "cipher",
  getPinnedAccountRecoveryAbuseKey: () => "abuse-key",
  ledgerRepository: {},
  orderOperationsRepository: {},
  orderRepository: {},
  organizationRepository: {},
  productRepository: {},
  promoCodeRepository: {},
  sellerAccountForProduct: (product: { authorId: string; organizationId: string | null }) =>
    product.organizationId ? `org:${product.organizationId}` : `user:${product.authorId}`,
  sessionRepository: {},
  userRepository: {},
  walletFxRateRepository: {},
  walletOrderSettlementRepository: {},
  walletSellerHoldRepository: {},
  walletTopupRepository: {},
  walletWithdrawalRepository: {},
}));

const siteRoot = fileURLToPath(new URL("../..", import.meta.url));

function source(relativePath: string): string {
  return readFileSync(path.join(siteRoot, relativePath), "utf8");
}

const buyerId = "usr_buyer";

function personalListing(price = 1200) {
  return {
    id: "prd_self",
    authorId: buyerId,
    organizationId: null as string | null,
    price,
    currency: "USD",
    licenseModel: "personal",
    currentVersion: "1.0.0",
  };
}

function walletService(listings: readonly unknown[]) {
  const orders = { create: vi.fn(async (order: unknown) => order) };
  const settlements = { settle: vi.fn(async () => ({ orderId: "ord_settled" })) };
  const products = { listPublishedPaidByIds: vi.fn(async () => [...listings]) };
  const service = new WalletPaymentService(
    [],
    undefined,
    undefined,
    undefined,
    settlements as never,
    orders as never,
    products as never,
  );
  return { service, orders, settlements };
}

describe("AUD-40 self-purchase checkout", () => {
  const buyer = { id: buyerId, role: "user" } as never;

  it("rejects before any pending order row is written", async () => {
    const { service, orders, settlements } = walletService([personalListing()]);

    await expect(
      service.checkoutAndSettleFromWallet({
        user: buyer,
        currentToken: "tok_test",
        productIds: ["prd_self"],
      }),
    ).rejects.toMatchObject({
      message: "Buyer cannot purchase own listing",
      statusCode: 409,
      code: "WALLET_SPEND_INVALID",
    });

    expect(orders.create).not.toHaveBeenCalled();
    expect(settlements.settle).not.toHaveBeenCalled();
  });

  it("still sells organization-owned listings to their own author", async () => {
    const { service, orders, settlements } = walletService([
      { ...personalListing(), organizationId: "org_acme" },
    ]);

    await expect(
      service.checkoutAndSettleFromWallet({
        user: buyer,
        currentToken: "tok_test",
        productIds: ["prd_self"],
      }),
    ).resolves.toBeTruthy();

    expect(orders.create).toHaveBeenCalledTimes(1);
    expect(settlements.settle).toHaveBeenCalledTimes(1);
  });

  it("keeps the guard ahead of the first order write in source order", () => {
    const serviceSource = source("src/lib/services/commerce/wallet-payment-service.ts");
    const orderedAt = serviceSource.indexOf("const ordered = uniqueIds.map");
    const guardAt = serviceSource.indexOf("Buyer cannot purchase own listing");
    const insertAt = serviceSource.indexOf("await this.createPendingPaidOrder(");

    expect(orderedAt).toBeGreaterThanOrEqual(0);
    expect(guardAt).toBeGreaterThan(orderedAt);
    expect(insertAt).toBeGreaterThan(guardAt);
    expect(serviceSource).toContain("sellerAccountForProduct(product)");
  });
});

describe("AUD-40 acquire wallet CTA", () => {
  const personal = { authorId: buyerId, organizationId: null };

  it("hides the wallet CTA from the seller of a personal listing", () => {
    expect(isOwnPersonalListing(personal, buyerId)).toBe(true);
    expect(
      canPayWithWallet({ walletEnabled: true, price: 1200, listing: personal, actorId: buyerId }),
    ).toBe(false);
  });

  it("keeps the CTA for guests, other buyers and organization-owned listings", () => {
    expect(isOwnPersonalListing(personal, null)).toBe(false);
    expect(
      canPayWithWallet({
        walletEnabled: true,
        price: 1200,
        listing: personal,
        actorId: "usr_other",
      }),
    ).toBe(true);

    const orgOwned = { authorId: buyerId, organizationId: "org_acme" };
    expect(isOwnPersonalListing(orgOwned, buyerId)).toBe(false);
    expect(
      canPayWithWallet({ walletEnabled: true, price: 1200, listing: orgOwned, actorId: buyerId }),
    ).toBe(true);

    expect(
      canPayWithWallet({ walletEnabled: false, price: 1200, listing: personal, actorId: null }),
    ).toBe(false);
    expect(
      canPayWithWallet({ walletEnabled: true, price: 0, listing: personal, actorId: null }),
    ).toBe(false);
  });

  it("ships the owner fields to the client and gates on the predicate", () => {
    const route = source("src/app/api/products/[id]/route.ts");
    expect(route).toContain("authorId: product.authorId");
    expect(route).toContain("organizationId: product.organizationId");

    const page = source("src/features/commerce/components/acquire-page.tsx");
    expect(page).toContain("authorId: string;");
    expect(page).toContain("organizationId: string | null;");
    expect(page).toContain("const walletPurchase = canPayWithWallet({");
    expect(page).not.toContain("walletPurchase = walletEnabled && product.price > 0");
  });
});

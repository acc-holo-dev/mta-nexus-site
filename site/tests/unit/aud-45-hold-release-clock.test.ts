import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  browserMutationHeaders,
  stubBrowserMutationOrigin,
} from "../helpers/browser-mutation-headers";

const state = vi.hoisted(() => ({
  user: { id: "usr_seller", role: "user" } as { id: string; role: string } | null,
  allowed: true,
  engine: true,
  resolveSellerAccountId: vi.fn(),
  releaseMaturedHolds: vi.fn(),
}));

vi.mock("../../src/lib/services/accounts/auth-service", () => ({
  authService: { getSession: async () => state.user },
}));

vi.mock("../../src/lib/services/commerce/wallet-payment-service", () => ({
  isWalletEngineEnabled: () => state.engine,
  WalletPaymentService: class {
    resolveSellerAccountId = state.resolveSellerAccountId;
    releaseMaturedHolds = state.releaseMaturedHolds;
  },
}));

vi.mock("@nexus/security", () => ({
  consumeRateLimit: async () => ({ success: state.allowed }),
  getClientIp: () => "127.0.0.1",
}));

import { POST as releaseMatured } from "../../src/app/api/wallet/holds/release-matured/route";

function releaseRequest(body: unknown) {
  return new NextRequest("https://nexus.test/api/wallet/holds/release-matured", {
    method: "POST",
    headers: {
      ...browserMutationHeaders(),
      "content-type": "application/json",
      cookie: "nexus_session=wallet-token",
      "x-nexus-actor-id": "usr_seller",
    },
    body: JSON.stringify(body),
  });
}

describe("AUD-45 seller hold release clock", () => {
  beforeEach(() => {
    stubBrowserMutationOrigin();
    state.user = { id: "usr_seller", role: "user" };
    state.allowed = true;
    state.engine = true;
    state.resolveSellerAccountId.mockReset().mockResolvedValue("user:usr_seller");
    state.releaseMaturedHolds.mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects a seller-supplied future nowIso without releasing anything", async () => {
    const response = await releaseMatured(
      // The seller claims a clock far past every releaseAt to mature future holds.
      releaseRequest({ nowIso: "2099-01-01T00:00:00.000Z" }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "WALLET_HOLD_INVALID" });
    // AUD-45: the forged clock must not reach the service, so no status or balance change.
    expect(state.releaseMaturedHolds).not.toHaveBeenCalled();
  });

  it("rejects a seller-supplied past nowIso as well", async () => {
    const response = await releaseMatured(releaseRequest({ nowIso: "2000-01-01T00:00:00.000Z" }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "WALLET_HOLD_INVALID" });
    expect(state.releaseMaturedHolds).not.toHaveBeenCalled();
  });

  it("rejects nowIso smuggled alongside an organizationId", async () => {
    state.resolveSellerAccountId.mockResolvedValue("org:org_sellers");
    const response = await releaseMatured(
      releaseRequest({ organizationId: "org_sellers", nowIso: "2099-01-01T00:00:00.000Z" }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "WALLET_HOLD_INVALID" });
    expect(state.releaseMaturedHolds).not.toHaveBeenCalled();
  });

  it("releases with the server clock only, passing no nowIso to the service", async () => {
    state.releaseMaturedHolds.mockResolvedValueOnce([
      {
        id: "wsh_due",
        orderId: "ord_due",
        amount: 500,
        currency: "EUR",
        status: "released",
        releaseLedgerBatchId: "whold_rel_wsh_due",
      },
    ]);

    const response = await releaseMatured(releaseRequest({}));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      accountId: "user:usr_seller",
      released: [{ id: "wsh_due", status: "released" }],
    });
    // The seller path takes only the account id; no caller clock is forwarded.
    expect(state.releaseMaturedHolds).toHaveBeenCalledWith("user:usr_seller");
  });
});

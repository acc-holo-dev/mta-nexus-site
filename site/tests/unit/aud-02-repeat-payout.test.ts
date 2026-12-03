import {
  createWithdrawalIntent,
  type LedgerPosting,
  markWithdrawalAwaitingProvider,
  StubPaymentProvider,
  type TopUpIntent,
  type WithdrawalIntent,
} from "@nexus/domain";
import { describe, expect, it, vi } from "vitest";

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
  sessionRepository: {},
  userRepository: {},
  walletFxRateRepository: {},
  walletOrderSettlementRepository: {},
  walletSellerHoldRepository: {},
  walletTopupRepository: {},
  walletWithdrawalRepository: {},
}));

import { WalletPaymentService } from "../../src/lib/services/commerce/wallet-payment-service";

const signatureHeaders = { "x-nexus-stub-signature": "stub-ok" };
const nowIso = "2026-11-27T00:00:00.000Z";

function eventBody(
  kind: "topup_succeeded" | "payout_succeeded" | "payout_failed",
  intentId: string,
  amount: number,
) {
  return JSON.stringify({
    kind,
    intentId,
    amount,
    currency: "EUR",
    providerEventId: `stub_evt_${kind}`,
  });
}

/**
 * Payout repository double. `entries` models the repository contract: postings
 * are returned only when this call wrote them; a repeat of an already applied
 * provider event returns `null`.
 */
function memoryWithdrawals(initial: WithdrawalIntent, repeatWritesPostings: boolean) {
  const byId = new Map<string, WithdrawalIntent>([[initial.id, initial]]);
  const calls = { fail: 0 };
  return {
    calls,
    async findById(id: string) {
      return byId.get(id) ?? null;
    },
    async failVerified(input: {
      intentId: string;
      providerEventId: string;
      settleLedgerBatchId: string;
      entries: LedgerPosting[];
    }) {
      calls.fail += 1;
      const current = byId.get(input.intentId);
      if (!current) throw new Error("missing withdrawal");
      const next: WithdrawalIntent = {
        ...current,
        status: "failed",
        providerEventId: input.providerEventId,
      };
      byId.set(input.intentId, next);
      const alreadyApplied =
        current.status === "failed" && current.providerEventId === input.providerEventId;
      if (alreadyApplied && !repeatWritesPostings) {
        return { intent: next, entries: null };
      }
      return { intent: next, entries: input.entries };
    },
  };
}

function memoryTopups(creditReturnsPostings: boolean) {
  const byId = new Map<string, TopUpIntent>();
  const byKey = new Map<string, string>();
  return {
    async findById(id: string) {
      return byId.get(id) ?? null;
    },
    async findByIdempotencyKey(key: string) {
      const id = byKey.get(key);
      return id ? (byId.get(id) ?? null) : null;
    },
    async insertAwaiting(input: { intent: TopUpIntent }) {
      byId.set(input.intent.id, input.intent);
      byKey.set(input.intent.idempotencyKey, input.intent.id);
      return input.intent;
    },
    async creditVerified(input: {
      intentId: string;
      providerEventId: string;
      ledgerBatchId: string;
      entries: LedgerPosting[];
    }) {
      const current = byId.get(input.intentId);
      if (!current) throw new Error("missing top-up");
      const next: TopUpIntent = {
        ...current,
        status: "succeeded",
        providerEventId: input.providerEventId,
      };
      byId.set(input.intentId, next);
      return { intent: next, entries: creditReturnsPostings ? input.entries : null };
    },
  };
}

function pendingWithdrawal(id: string) {
  return markWithdrawalAwaitingProvider(
    createWithdrawalIntent({
      id,
      accountId: "user:usr_seller",
      amount: 250,
      currency: "EUR",
      providerId: "stub",
      idempotencyKey: `idem_${id}`,
      nowIso,
    }),
    `stub_payout_${id}`,
  );
}

function serviceWith(withdrawals: unknown, topups: unknown = memoryTopups(true), ledger = {}) {
  return new WalletPaymentService(
    [new StubPaymentProvider()],
    topups as never,
    withdrawals as never,
    ledger as never,
  );
}

async function startTopUp(service: WalletPaymentService) {
  return service.startTopUp({
    accountId: "user:usr_seller",
    amount: 250,
    currency: "EUR",
    providerId: "stub",
    idempotencyKey: "idem_aud02_topup",
    returnPath: "/workspace/wallet",
    nowIso,
  });
}

describe("AUD-02 duplicate provider events do not resurrect wallet postings", () => {
  it("returns the postings the payout repository wrote on the first failure", async () => {
    const withdrawal = pendingWithdrawal("wwd_aud02_first");
    const withdrawals = memoryWithdrawals(withdrawal, true);
    const service = serviceWith(withdrawals);

    const failed = await service.applyVerifiedWebhook(
      "stub",
      eventBody("payout_failed", withdrawal.id, 250),
      signatureHeaders,
    );

    expect(failed.kind).toBe("payout_failed");
    expect(failed.intent.status).toBe("failed");
    expect(failed.entries).not.toBeNull();
    expect(failed.entries?.length).toBeGreaterThan(0);
    expect(withdrawals.calls.fail).toBe(1);
  });

  it("returns no postings when the same payout failure is verified again", async () => {
    const withdrawal = pendingWithdrawal("wwd_aud02_repeat");
    // The double returns postings on any repeat; only the service can decide
    // that a repeat is not a new movement.
    const withdrawals = memoryWithdrawals(withdrawal, true);
    const service = serviceWith(withdrawals);
    const body = eventBody("payout_failed", withdrawal.id, 250);

    const first = await service.applyVerifiedWebhook("stub", body, signatureHeaders);
    const repeat = await service.applyVerifiedWebhook("stub", body, signatureHeaders);

    expect(first.entries).not.toBeNull();
    expect(repeat.kind).toBe("payout_failed");
    expect(repeat.intent.status).toBe("failed");
    expect(repeat.entries).toBeNull();
    expect(withdrawals.calls.fail).toBe(1);
  });

  it("reports a repeated payout failure as not settled", async () => {
    const withdrawal = pendingWithdrawal("wwd_aud02_flag");
    const withdrawals = memoryWithdrawals(withdrawal, true);
    const service = serviceWith(withdrawals);
    const body = eventBody("payout_failed", withdrawal.id, 250);

    await service.applyVerifiedWebhook("stub", body, signatureHeaders);
    const repeat = await service.applyVerifiedWebhook("stub", body, signatureHeaders);

    // Mirrors the webhook route: settled = kind.startsWith("payout_") && entries !== null.
    const settled = repeat.kind.startsWith("payout_") && repeat.entries !== null;
    expect(settled).toBe(false);
  });

  it("does not throw when a failed withdrawal's failure is redelivered", async () => {
    const withdrawal: WithdrawalIntent = {
      ...pendingWithdrawal("wwd_aud02_failed"),
      status: "failed",
      providerEventId: "stub_evt_payout_failed",
    };
    const withdrawals = memoryWithdrawals(withdrawal, true);
    const service = serviceWith(withdrawals);

    const repeat = await service.applyVerifiedWebhook(
      "stub",
      eventBody("payout_failed", withdrawal.id, 250),
      signatureHeaders,
    );

    expect(repeat.entries).toBeNull();
    expect(repeat.intent.status).toBe("failed");
    expect(withdrawals.calls.fail).toBe(0);
  });

  it("returns no postings when the top-up repository reports no new entries", async () => {
    const withdrawals = memoryWithdrawals(pendingWithdrawal("wwd_aud02_unused"), true);
    const topups = memoryTopups(false);
    const service = serviceWith(withdrawals, topups);
    const started = await startTopUp(service);

    const credited = await service.applyVerifiedWebhook(
      "stub",
      eventBody("topup_succeeded", started.intent.id, 250),
      signatureHeaders,
    );

    expect(credited.intent.status).toBe("succeeded");
    expect(credited.kind).toBe("topup_succeeded");
    expect(credited.entries).toBeNull();
  });

  it("returns no postings when a repeated payout success hits a settled intent", async () => {
    const withdrawal: WithdrawalIntent = {
      ...pendingWithdrawal("wwd_aud02_settled"),
      status: "succeeded",
      providerEventId: "stub_evt_payout_succeeded",
    };
    const withdrawals = memoryWithdrawals(withdrawal, false);
    const service = serviceWith(withdrawals);

    const repeat = await service.applyVerifiedWebhook(
      "stub",
      eventBody("payout_succeeded", withdrawal.id, 250),
      signatureHeaders,
    );

    expect(repeat.kind).toBe("payout_succeeded");
    expect(repeat.entries).toBeNull();
    expect(withdrawals.calls.fail).toBe(0);
  });
});

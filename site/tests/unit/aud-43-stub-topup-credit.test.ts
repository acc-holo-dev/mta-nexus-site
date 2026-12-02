import { type LedgerPosting, StubPaymentProvider, type TopUpIntent } from "@nexus/domain";
import { afterEach, describe, expect, it, vi } from "vitest";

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

const BUYER = "user:usr_buyer";

function memoryTopups() {
  const byId = new Map<string, TopUpIntent>();
  const calls = { findById: 0, markSucceeded: 0, markFailed: 0, creditVerified: 0 };
  return {
    calls,
    byId,
    async findById(id: string) {
      calls.findById += 1;
      return byId.get(id) ?? null;
    },
    async findByIdempotencyKey(key: string) {
      for (const intent of byId.values()) {
        if (intent.idempotencyKey === key) return intent;
      }
      return null;
    },
    async insertAwaiting(input: { intent: TopUpIntent }) {
      byId.set(input.intent.id, input.intent);
      return input.intent;
    },
    async markSucceeded(input: { intentId: string }) {
      calls.markSucceeded += 1;
      const current = byId.get(input.intentId);
      if (!current) throw new Error("missing top-up");
      const next = { ...current, status: "succeeded" as const };
      byId.set(input.intentId, next);
      return next;
    },
    async creditVerified(input: { intentId: string; entries: LedgerPosting[] }) {
      calls.markSucceeded += 1;
      const current = byId.get(input.intentId);
      if (!current) throw new Error("missing top-up");
      const next = { ...current, status: "succeeded" as const };
      byId.set(input.intentId, next);
      return { intent: next, entries: input.entries };
    },
    async markFailed(intentId: string) {
      calls.markFailed += 1;
      const current = byId.get(intentId);
      if (!current) throw new Error("missing top-up");
      const next = { ...current, status: "failed" as const };
      byId.set(intentId, next);
      return next;
    },
  };
}

function memoryLedger() {
  const batches: string[] = [];
  return {
    batches,
    async post(idempotencyKey: string, entries: LedgerPosting[]) {
      batches.push(idempotencyKey);
      return entries;
    },
  };
}

function memoryWithdrawals() {
  return {
    async findById() {
      return null;
    },
    async settleVerified() {
      throw new Error("unexpected withdraw settlement");
    },
    async failVerified() {
      throw new Error("unexpected withdraw failure");
    },
  };
}

function harness() {
  const topups = memoryTopups();
  const ledger = memoryLedger();
  const service = new WalletPaymentService(
    [new StubPaymentProvider()],
    topups as never,
    memoryWithdrawals() as never,
    ledger as never,
  );
  return { service, topups, ledger };
}

async function startTopUp(service: WalletPaymentService) {
  return service.startTopUp({
    accountId: BUYER,
    amount: 250,
    currency: "EUR",
    providerId: "stub",
    idempotencyKey: "idem_aud43_topup",
    returnPath: "/workspace/wallet",
    nowIso: "2026-11-27T00:00:00.000Z",
  });
}

describe("AUD-43 stub top-up credit", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("credits a stub top-up outside production", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXUS_WALLET_ENGINE", "1");
    const { service, topups, ledger } = harness();
    const started = await startTopUp(service);

    const result = await service.creditStubTopUp({
      intentId: started.intent.id,
      accountId: BUYER,
      outcome: "succeeded",
    });

    expect(result.credited).toBe(true);
    expect(result.intent.status).toBe("succeeded");
    expect(result.kind).toBe("topup_succeeded");
    expect(ledger.batches).toEqual([]);
    expect(await topups.findById(started.intent.id)).toMatchObject({ status: "succeeded" });
  });

  it("marks a stub top-up failed outside production", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXUS_WALLET_ENGINE", "1");
    const { service, topups, ledger } = harness();
    const started = await startTopUp(service);

    const result = await service.creditStubTopUp({
      intentId: started.intent.id,
      accountId: BUYER,
      outcome: "failed",
    });

    expect(result.credited).toBe(false);
    expect(result.intent.status).toBe("failed");
    expect(topups.calls.markFailed).toBe(1);
    expect(ledger.batches).toEqual([]);
  });

  it("refuses the stub credit in production without crediting balance", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXUS_WALLET_ENGINE", "1");
    const { service, topups, ledger } = harness();
    const started = await startTopUp(service);

    await expect(
      service.creditStubTopUp({
        intentId: started.intent.id,
        accountId: BUYER,
        outcome: "succeeded",
      }),
    ).rejects.toMatchObject({
      name: "AppError",
      statusCode: 403,
      code: "STUB_TOPUP_CREDIT_FORBIDDEN",
    });

    expect(ledger.batches).toEqual([]);
    expect(topups.calls.markSucceeded).toBe(0);
    expect(topups.calls.creditVerified).toBe(0);
    expect(topups.calls.markFailed).toBe(0);
    expect(await topups.findById(started.intent.id)).toMatchObject({
      status: "awaiting_provider",
    });
  });

  it("refuses in production before reading the intent at all", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXUS_WALLET_ENGINE", "1");
    const { service, topups, ledger } = harness();
    const started = await startTopUp(service);
    const readsBefore = topups.calls.findById;

    await expect(
      service.creditStubTopUp({
        intentId: started.intent.id,
        accountId: BUYER,
        outcome: "failed",
      }),
    ).rejects.toMatchObject({ code: "STUB_TOPUP_CREDIT_FORBIDDEN" });

    expect(topups.calls.findById).toBe(readsBefore);
    expect(ledger.batches).toEqual([]);
    expect(await topups.findById(started.intent.id)).toMatchObject({
      status: "awaiting_provider",
    });
  });
});

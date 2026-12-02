import { AppError } from "@nexus/domain";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  browserMutationHeaders,
  stubBrowserMutationOrigin,
} from "../helpers/browser-mutation-headers";

const CORRECT = "correct-horse";

const state = vi.hoisted(() => ({
  user: { id: "usr_wallet", email: "wallet@nexus.test", role: "user" } as {
    id: string;
    email: string;
    role: string;
  } | null,
  allowed: true,
  engine: true,
  withdraw: true,
  storeHash: "hashed-password" as string | null,
  proofAccepted: true,
  confirm: vi.fn(),
  startWithdrawal: vi.fn(),
  cancelWithdrawal: vi.fn(),
  settleStubWithdrawal: vi.fn(),
  resolveSellerAccountId: vi.fn(),
}));

vi.mock("../../src/lib/services/accounts/auth-service", () => ({
  authService: {
    getSession: async () => state.user,
    confirmStaffActionPassword: async (input: { email: string; currentPassword: string }) => {
      state.confirm(input);
      // Mirrors authService.confirmStaffActionPassword: unknown account or bad
      // password both surface as a non-retryable 401 fresh-auth failure.
      if (!state.storeHash || input.currentPassword !== CORRECT) {
        throw new AppError("Current password is incorrect", 401, "FRESH_AUTH_REQUIRED");
      }
      return { expectedPasswordHash: state.storeHash };
    },
  },
}));

vi.mock("../../src/lib/services/commerce/wallet-payment-service", () => ({
  isWalletEngineEnabled: () => state.engine,
  isWalletWithdrawEnabled: () => state.engine && state.withdraw,
  WalletPaymentService: class {
    startWithdrawal = state.startWithdrawal;
    cancelWithdrawal = state.cancelWithdrawal;
    settleStubWithdrawal = state.settleStubWithdrawal;
    resolveSellerAccountId = state.resolveSellerAccountId;
  },
}));

/**
 * AUD-41: keep the real policy table so the route's proof assertion is exercised against
 * `freshAuthRequirement("withdrawal")` rather than a stubbed answer.
 */
vi.mock("@nexus/security", async () => {
  const actual = await vi.importActual<typeof import("@nexus/security")>("@nexus/security");
  return {
    ...actual,
    consumeRateLimit: async () => ({ success: state.allowed }),
    getClientIp: () => "127.0.0.1",
  };
});

import { POST as cancel } from "../../src/app/api/wallet/withdrawals/[id]/cancel/route";
import { POST as stubSettle } from "../../src/app/api/wallet/withdrawals/[id]/stub-settle/route";
import { POST as start } from "../../src/app/api/wallet/withdrawals/route";

type ProofBody = Record<string, unknown>;

function post(path: string, body: ProofBody) {
  return new NextRequest(`https://nexus.test/api/wallet${path}`, {
    method: "POST",
    headers: {
      ...browserMutationHeaders(),
      "content-type": "application/json",
      cookie: "nexus_session=wallet-token",
      "x-nexus-actor-id": "usr_wallet",
    },
    body: JSON.stringify(body),
  });
}

const intent = (id: string) => ({
  intent: {
    id,
    status: "awaiting_provider",
    amount: 100,
    currency: "EUR",
    providerId: "stub",
    escrowAccountId: `escrow:wwithdraw_${id}`,
  },
});

const ROUTES = [
  {
    name: "start",
    call: (body: ProofBody) => start(post("/withdrawals", body)),
    body: () => ({
      amount: 100,
      currency: "EUR",
      providerId: "stub",
      idempotencyKey: "idem_proof_1",
    }),
    service: () => state.startWithdrawal,
    path: "/api/wallet/withdrawals",
  },
  {
    name: "cancel",
    call: (body: ProofBody) =>
      cancel(post("/withdrawals/wwd_proof_1/cancel", body), {
        params: Promise.resolve({ id: "wwd_proof_1" }),
      }),
    body: () => ({}),
    service: () => state.cancelWithdrawal,
    path: "/api/wallet/withdrawals/[id]/cancel",
  },
  {
    name: "stub-settle",
    call: (body: ProofBody) =>
      stubSettle(post("/withdrawals/wwd_proof_1/stub-settle", body), {
        params: Promise.resolve({ id: "wwd_proof_1" }),
      }),
    body: () => ({ outcome: "succeeded" }),
    service: () => state.settleStubWithdrawal,
    path: "/api/wallet/withdrawals/[id]/stub-settle",
  },
] as const;

describe("AUD-41 withdrawal fresh auth", () => {
  beforeEach(() => {
    stubBrowserMutationOrigin();
    state.user = { id: "usr_wallet", email: "wallet@nexus.test", role: "user" };
    state.allowed = true;
    state.engine = true;
    state.withdraw = true;
    state.storeHash = "hashed-password";
    state.proofAccepted = true;
    state.confirm.mockReset();
    state.startWithdrawal.mockReset().mockResolvedValue(intent("wwd_proof_1"));
    state.cancelWithdrawal.mockReset().mockResolvedValue({
      intent: { ...intent("wwd_proof_1").intent, status: "cancelled" },
    });
    state.settleStubWithdrawal.mockReset().mockResolvedValue({
      ...intent("wwd_proof_1"),
      kind: "payout_succeeded",
      settled: true,
    });
    state.resolveSellerAccountId.mockReset().mockResolvedValue("user:usr_wallet");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe.each(ROUTES)("$path", (route) => {
    it(`rejects a missing current password before ${route.name} touches the service`, async () => {
      const response = await route.call(route.body());
      // The schema requires the field, so the body never reaches service code.
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "WALLET_WITHDRAW_INVALID" });
      expect(route.service()).not.toHaveBeenCalled();
      expect(state.resolveSellerAccountId).not.toHaveBeenCalled();
      expect(state.confirm).not.toHaveBeenCalled();
    });

    it(`rejects a blank current password before ${route.name} touches the service`, async () => {
      const response = await route.call({ ...route.body(), currentPassword: "" });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "WALLET_WITHDRAW_INVALID" });
      expect(route.service()).not.toHaveBeenCalled();
      expect(state.resolveSellerAccountId).not.toHaveBeenCalled();
    });

    it(`rejects a wrong current password with 401 before ${route.name} writes`, async () => {
      const response = await route.call({ ...route.body(), currentPassword: "wrong-horse" });
      expect(response.status).toBe(401);
      const payload = await response.json();
      expect(payload.code).toBe("FRESH_AUTH_REQUIRED");
      expect(JSON.stringify(payload)).not.toContain("wrong-horse");
      expect(state.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ email: "wallet@nexus.test", currentPassword: "wrong-horse" }),
      );
      expect(route.service()).not.toHaveBeenCalled();
      expect(state.resolveSellerAccountId).not.toHaveBeenCalled();
    });

    it(`calls ${route.name} once the current password is proven`, async () => {
      const response = await route.call({ ...route.body(), currentPassword: CORRECT });
      expect(response.status).toBe(200);
      expect(route.service()).toHaveBeenCalledTimes(1);
      // The plaintext proof never travels into the service payload.
      expect(JSON.stringify(route.service().mock.calls)).not.toContain(CORRECT);
    });
  });

  it("rejects an anonymous caller with 401 before any password check", async () => {
    state.user = null;
    const response = await start(
      post("/withdrawals", {
        amount: 100,
        currency: "EUR",
        providerId: "stub",
        idempotencyKey: "idem_proof_anon",
        currentPassword: CORRECT,
      }),
    );
    expect(response.status).toBe(401);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.startWithdrawal).not.toHaveBeenCalled();
  });

  it("rejects a cross-site mutation with 403 before any password check", async () => {
    const request = new NextRequest("https://nexus.test/api/wallet/withdrawals", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "nexus_session=wallet-token",
        "x-nexus-actor-id": "usr_wallet",
        origin: "https://evil.test",
      },
      body: JSON.stringify({
        amount: 100,
        currency: "EUR",
        providerId: "stub",
        idempotencyKey: "idem_proof_cross",
        currentPassword: CORRECT,
      }),
    });
    const response = await start(request);
    expect(response.status).toBe(403);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.startWithdrawal).not.toHaveBeenCalled();
  });

  it("keeps the rate-limit rejection ahead of the password check", async () => {
    state.allowed = false;
    const response = await start(
      post("/withdrawals", {
        amount: 100,
        currency: "EUR",
        providerId: "stub",
        idempotencyKey: "idem_proof_rate",
        currentPassword: CORRECT,
      }),
    );
    expect(response.status).toBe(429);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.startWithdrawal).not.toHaveBeenCalled();
  });

  it("checks the proof for the withdrawal action, not staff_action", async () => {
    // Sanity: the policy table keeps withdrawal on current_password and session-insufficient.
    const security = await vi
      .importActual<typeof import("@nexus/security")>("@nexus/security")
      .then((mod) => mod);
    const requirement = security.freshAuthRequirement("withdrawal");
    expect(requirement.sessionSatisfies).toBe(false);
    expect(requirement.recheckInsideTransaction).toBe(true);
    expect(requirement.acceptedProofs).toContain("current_password");
    expect(security.freshAuthProofAccepted("withdrawal", "session")).toBe(false);
  });
});

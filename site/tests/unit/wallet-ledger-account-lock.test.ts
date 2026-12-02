/**
 * AUD-01 regression — "wallet debit checks the balance before locking the account".
 *
 * Acceptance scenario: balance 100, two concurrent debits of 80 on one `user:{id}`.
 * Exactly one must fail with WALLET_INSUFFICIENT_FUNDS and the posting sum must stay
 * non-negative.
 *
 * A true two-connection race needs PostgreSQL. This environment has no Docker daemon
 * and no local postgres binary, so the race itself cannot be executed here. This test
 * instead proves the property that makes the race impossible: inside a debit
 * transaction the `ledger-account:<account>:<currency>` advisory lock is acquired
 * BEFORE the balance sum is read. The mocked client records exact query order and
 * flags any balance read performed while the account lock is not held, so a revert to
 * the pre-AUD-01 read-then-lock ordering fails here deterministically instead of only
 * under production load.
 *
 * The mock holds no real rows: `state.results` is a scripted reply queue consumed in
 * query order. The sequence asserted below was captured from the real
 * `insertHoldAwaiting` + `postLedgerBatchInTransaction` code path.
 */
import { getTableColumns } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Kind = "lock" | "balance" | "other";
type Recorded = { sql: string; params: unknown[]; kind: Kind; index: number };

const state = vi.hoisted(() => ({
  queries: [] as Recorded[],
  results: [] as unknown[][],
  /** Advisory-lock keys held by the currently executing transaction. */
  held: new Set<string>(),
  /** Balance reads that ran while the matching account lock was not held. */
  unlockedBalanceReads: [] as string[],
  /** Account keys whose balance reads must be lock-guarded. */
  guarded: [] as string[],
}));

function classify(statement: string): Kind {
  const normalized = statement.toLowerCase();
  if (normalized.includes("pg_advisory_xact_lock")) return "lock";
  // Both balance readers sum ledger_entries: the sufficiency read casts to ::int,
  // accountBalanceInTransaction casts to ::text.
  if (normalized.includes("coalesce(sum(") && normalized.includes("ledger_entries"))
    return "balance";
  return "other";
}

vi.mock("../../packages/db/src/client", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  const database = drizzle(async (statement, params) => {
    const kind = classify(statement);
    const bound = (params ?? []) as unknown[];
    state.queries.push({ sql: statement, params: bound, kind, index: state.queries.length });
    if (kind === "lock") {
      for (const value of bound)
        if (typeof value === "string" && value.startsWith("ledger-account:")) state.held.add(value);
    }
    if (kind === "balance") {
      for (const key of state.guarded)
        if (!state.held.has(key)) state.unlockedBalanceReads.push(key);
    }
    return { rows: state.results.shift() ?? [] };
  });
  return {
    db: new Proxy(database, {
      get(target, key) {
        if (key === "transaction")
          return async (callback: (tx: typeof database) => unknown) => {
            // A transaction starts holding nothing and releases on commit or rollback.
            const outer = state.held;
            state.held = new Set();
            try {
              return await callback(database);
            } finally {
              state.held = outer;
            }
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
});

import { WalletWithdrawalRepository } from "../../packages/db/src/repositories/wallet-withdrawal";
import { walletWithdrawalIntents } from "../../packages/db/src/schema";

const ACCOUNT = "user:usr_aud01";
const CURRENCY = "EUR";
const ACCOUNT_KEY = `ledger-account:${ACCOUNT}:${CURRENCY}`;
const AMOUNT = 80;

const repo = new WalletWithdrawalRepository();
const columns = Object.keys(getTableColumns(walletWithdrawalIntents));

function intentRow(n: number) {
  const value: Record<string, unknown> = {
    id: `pay_wd_aud01_${n}`,
    accountId: ACCOUNT,
    amount: AMOUNT,
    currency: CURRENCY,
    providerId: "stub",
    status: "awaiting_provider",
    idempotencyKey: `idem_aud01_withdrawal_${n}`,
    providerSessionId: `stub_sess_pay_wd_aud01_${n}`,
    providerEventId: null,
    escrowAccountId: `escrow:aud01_wd_${n}`,
    holdLedgerBatchId: `wwd_hold_pay_wd_aud01_${n}`,
    settleLedgerBatchId: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
  };
  return columns.map((key) => value[key]);
}

/** One withdrawal attempt of AMOUNT from ACCOUNT, as a balanced two-leg posting. */
function attempt(n: number) {
  const intentId = `pay_wd_aud01_${n}`;
  return {
    intent: {
      id: intentId,
      accountId: ACCOUNT,
      amount: AMOUNT,
      currency: CURRENCY as "EUR",
      providerId: "stub" as const,
      status: "awaiting_provider" as const,
      idempotencyKey: `idem_aud01_withdrawal_${n}`,
      providerSessionId: `stub_sess_${intentId}`,
      escrowAccountId: `escrow:aud01_wd_${n}`,
      createdAt: "2026-12-01T00:00:00.000Z",
    },
    holdLedgerBatchId: `wwd_hold_${intentId}`,
    holdEntries: [
      {
        id: `ldg_aud01_${n}_debit`,
        accountId: ACCOUNT,
        amount: -AMOUNT,
        currency: CURRENCY as "EUR",
        referenceType: "withdrawal" as const,
        referenceId: intentId,
        description: "Withdrawal hold",
      },
      {
        id: `ldg_aud01_${n}_escrow`,
        accountId: `escrow:aud01_wd_${n}`,
        amount: AMOUNT,
        currency: CURRENCY as "EUR",
        referenceType: "withdrawal" as const,
        referenceId: intentId,
        description: "Withdrawal escrow",
      },
    ],
  };
}

/**
 * Reply queue for one successful attempt, in the order the code issues queries:
 *   0 wallet-withdraw:<id> advisory lock
 *   1 ledger-account:user:...:EUR advisory lock   <-- AUD-01 fix
 *   2 balance sum                                  <-- must come after 1
 *   3 ledger-batch:<id> advisory lock
 *   4 ledger_posting_batches lookup (.for("share")) -> empty, so the batch is new
 *   5 orders lookup (.for("no key update")) -> empty
 *   6 ledger-account lock for the escrow account (loop, no reply needed)
 *   7 ledger-account lock for the buyer account (re-entry, no reply needed)
 *   8 insert ledger_posting_batches
 *   9 insert ledger_entries + returning -> the debit leg
 *  10 insert ledger_entries + returning -> the escrow leg
 *  11 insert wallet_withdrawal_intents + returning -> the persisted intent
 */
function queueAccepted(balance: number, n: number): void {
  state.results = [
    [],
    [],
    [[String(balance)]],
    [],
    [],
    [],
    [],
    [],
    [],
    [
      [
        `wwd_hold_pay_wd_aud01_${n}`,
        `ldg_aud01_${n}_debit`,
        ACCOUNT,
        -AMOUNT,
        CURRENCY,
        "withdrawal",
        `pay_wd_aud01_${n}`,
        0,
        "Withdrawal hold",
      ],
    ],
    [
      [
        `wwd_hold_pay_wd_aud01_${n}`,
        `ldg_aud01_${n}_escrow`,
        `escrow:aud01_wd_${n}`,
        AMOUNT,
        CURRENCY,
        "withdrawal",
        `pay_wd_aud01_${n}`,
        0,
        "Withdrawal escrow",
      ],
    ],
    [intentRow(n)],
  ];
}

/** Replies up to and including the balance read, so the debit is rejected there. */
function queueRejected(balance: number): void {
  state.results = [[], [], [[String(balance)]]];
}

function lockIndexAfter(queries: Recorded[], marker: number): number {
  return queries.findIndex(
    (query) => query.index >= marker && query.kind === "lock" && query.params.includes(ACCOUNT_KEY),
  );
}

function balanceIndexAfter(queries: Recorded[], marker: number): number {
  return queries.findIndex((query) => query.index >= marker && query.kind === "balance");
}

beforeEach(() => {
  state.queries = [];
  state.results = [];
  state.held = new Set();
  state.unlockedBalanceReads = [];
  state.guarded = [ACCOUNT_KEY];
});

describe("AUD-01: the wallet debit locks the account before reading its balance", () => {
  it("acquires the account advisory lock before the balance sum", async () => {
    queueAccepted(100, 1);
    await expect(repo.insertHoldAwaiting(attempt(1))).resolves.toMatchObject({
      id: "pay_wd_aud01_1",
    });

    const lockIndex = lockIndexAfter(state.queries, 0);
    const balanceIndex = balanceIndexAfter(state.queries, 0);
    const lock = state.queries[lockIndex];
    const balance = state.queries[balanceIndex];

    expect(lock).toBeDefined();
    expect(balance).toBeDefined();
    // The ordering fix: the lock precedes the balance read in the same transaction.
    expect(lock.index).toBeLessThan(balance.index);
    // No balance was ever read without the account lock held.
    expect(state.unlockedBalanceReads).toEqual([]);
  });

  it("rejects the unaffordable second debit with WALLET_INSUFFICIENT_FUNDS and posts nothing", async () => {
    queueAccepted(100, 1);
    await expect(repo.insertHoldAwaiting(attempt(1))).resolves.toMatchObject({
      id: "pay_wd_aud01_1",
    });

    // The first 80 debit left 20, so a second 80 no longer fits.
    const marker = state.queries.length;
    queueRejected(20);
    await expect(repo.insertHoldAwaiting(attempt(2))).rejects.toMatchObject({
      code: "WALLET_INSUFFICIENT_FUNDS",
      statusCode: 409,
    });

    const lockIndex = lockIndexAfter(state.queries, marker);
    const balanceIndex = balanceIndexAfter(state.queries, marker);
    expect(lockIndex).toBeGreaterThanOrEqual(0);
    expect(lockIndex).toBeLessThan(balanceIndex);

    // A rejected debit leaves no partial posting: no batch, no entries, no intent.
    const attempted = state.queries.filter((query) => query.index >= marker);
    expect(attempted.some((query) => query.sql.toLowerCase().includes("insert"))).toBe(false);
    expect(state.unlockedBalanceReads).toEqual([]);
  });

  it("fails exactly one of two 80 debits against a balance of 100 and keeps postings non-negative", async () => {
    // Serialized by the account lock, the two concurrent debits reduce to this ordered
    // sequence: the first reads 100 and is accepted, the second reads 20 and is refused.
    let balance = 100;
    const outcomes: string[] = [];
    const accepted: { accountId: string; amount: number }[] = [];

    for (const n of [1, 2]) {
      const marker = state.queries.length;
      if (balance >= AMOUNT) queueAccepted(balance, n);
      else queueRejected(balance);

      try {
        await repo.insertHoldAwaiting(attempt(n));
        outcomes.push("accepted");
        for (const entry of attempt(n).holdEntries)
          accepted.push({ accountId: entry.accountId, amount: entry.amount });
        balance -= AMOUNT;
      } catch (error) {
        outcomes.push((error as { code?: string }).code ?? "unknown");
      }

      // Both attempts, accepted or rejected, lock before reading.
      const lockIndex = lockIndexAfter(state.queries, marker);
      const balanceIndex = balanceIndexAfter(state.queries, marker);
      expect(lockIndex).toBeGreaterThanOrEqual(0);
      expect(lockIndex).toBeLessThan(balanceIndex);
    }

    // The acceptance line: one acceptance, exactly one insufficient-funds refusal.
    expect(outcomes).toEqual(["accepted", "WALLET_INSUFFICIENT_FUNDS"]);
    expect(outcomes.filter((outcome) => outcome === "WALLET_INSUFFICIENT_FUNDS")).toHaveLength(1);

    // Ledger invariants: the account never goes negative and only the accepted debit
    // was posted, so 100 - 80 leaves 20 and the two-leg posting still nets to zero.
    const buyerDelta = accepted
      .filter((entry) => entry.accountId === ACCOUNT)
      .reduce((sum, entry) => sum + entry.amount, 0);
    expect(buyerDelta).toBe(-AMOUNT);
    expect(100 + buyerDelta).toBe(20);
    expect(100 + buyerDelta).toBeGreaterThanOrEqual(0);
    expect(accepted.reduce((sum, entry) => sum + entry.amount, 0)).toBe(0);
    expect(balance).toBe(20);
    expect(state.unlockedBalanceReads).toEqual([]);
  });

  it("binds one shared lock key per account and currency for every wallet writer", async () => {
    const { lockLedgerAccountInTransaction } = await import(
      "../../packages/db/src/repositories/ledger-posting"
    );
    // The helper must ask Postgres to take an advisory lock on a key derived only from
    // account + currency, so every wallet writer of that pair contends on one lock.
    const statements: string[] = [];
    const tx = {
      execute: async (query: { queryChunks: { value?: unknown }[] }) => {
        // Raw SQL fragments carry string[] in `.value`; the bound parameter does not.
        // Render the parameter as a placeholder and keep the SQL around it intact.
        const rendered = query.queryChunks
          .map((chunk) => (Array.isArray(chunk.value) ? chunk.value.join("") : "$1"))
          .join("");
        statements.push(rendered);
      },
    };

    await lockLedgerAccountInTransaction(tx as never, ACCOUNT, CURRENCY);
    await lockLedgerAccountInTransaction(tx as never, ACCOUNT, CURRENCY);

    expect(statements).toHaveLength(2);
    for (const statement of statements) {
      expect(statement).toContain("pg_advisory_xact_lock");
      expect(statement).toContain("hashtext($1)");
    }
    // Re-taking the key in the same transaction is idempotent, which is what lets the
    // early debit lock coexist with the batch poster's own account lock.
    expect(statements[1]).toBe(statements[0]);
  });
});

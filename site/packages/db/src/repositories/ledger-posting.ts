import { createHash } from "node:crypto";
import {
  AppError,
  type LedgerEntry,
  type LedgerPosting,
  validateLedgerPosting,
} from "@nexus/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { db } from "../client";
import { ledgerPostingBatches as batches, ledgerEntries, orders } from "../schema";

export type LedgerTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Advisory-lock key that serializes every writer of one account + currency. */
function accountLockKey(accountId: string, currency: string): string {
  return `ledger-account:${accountId}:${currency}`;
}

/**
 * Serialize wallet writers of one account + currency inside the caller's transaction.
 * Debit paths must call this BEFORE reading the balance: otherwise two concurrent
 * debits both read the same pre-debit balance, both pass the sufficiency check and
 * the account overdraws. The lock is transaction-scoped, so the same key acquired
 * later by postLedgerBatchInTransaction is a no-op re-entry of the held lock.
 */
export async function lockLedgerAccountInTransaction(
  tx: LedgerTransaction,
  accountId: string,
  currency: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${accountLockKey(accountId, currency)}))`,
  );
}

/**
 * Idempotent balanced journal write inside an open transaction.
 * Callers that also mutate orders/payments/entitlements must use this helper
 * so settlement stays atomic with the wallet spend posting.
 */
export async function postLedgerBatchInTransaction(
  tx: LedgerTransaction,
  idempotencyKey: string,
  entries: LedgerPosting[],
): Promise<LedgerEntry[]> {
  validateLedgerPosting(entries);
  if (!/^[A-Za-z0-9_-]{1,128}$/u.test(idempotencyKey))
    throw new AppError("Invalid posting key", 400, "LEDGER_POSTING_INVALID");
  const canonical = entries
    .map((e) => ({
      id: e.id,
      accountId: e.accountId,
      amount: e.amount,
      currency: e.currency,
      referenceType: e.referenceType,
      referenceId: e.referenceId,
      description: e.description,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const digest = fingerprint(canonical);

  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`ledger-batch:${idempotencyKey}`}))`,
  );
  const [existing] = await tx
    .select({ fingerprint: batches.fingerprint })
    .from(batches)
    .where(eq(batches.id, idempotencyKey))
    .limit(1)
    .for("share");
  if (existing) {
    if (existing.fingerprint !== digest)
      throw new AppError("Posting key already used", 409, "LEDGER_REQUEST_CONFLICT");
    return tx
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.batchId, idempotencyKey))
      .orderBy(asc(ledgerEntries.id)) as Promise<LedgerEntry[]>;
  }

  const references = [...new Set(canonical.map((e) => e.referenceId))].sort();
  const referencedOrders = await tx
    .select({ id: orders.id, status: orders.status })
    .from(orders)
    .where(inArray(orders.id, references))
    .orderBy(asc(orders.id))
    .for("no key update");
  if (
    referencedOrders.some((order) => order.status === "cancelled") ||
    canonical.some(
      (e) =>
        e.referenceType === "order" &&
        !referencedOrders.some((order) => order.id === e.referenceId),
    )
  )
    throw new AppError("Order cannot accept posting", 409, "ORDER_NOT_PAYABLE");

  const accounts = [...new Set(canonical.map((e) => `${e.accountId}:${e.currency}`))].sort();
  for (const account of accounts) {
    const separator = account.indexOf(":");
    await lockLedgerAccountInTransaction(
      tx,
      account.slice(0, separator),
      account.slice(separator + 1),
    );
  }

  await tx.insert(batches).values({ id: idempotencyKey, fingerprint: digest });
  const records: LedgerEntry[] = [];
  for (const entry of canonical) {
    const [record] = await tx
      .insert(ledgerEntries)
      .values({ ...entry, batchId: idempotencyKey, balanceAfter: 0 })
      .returning();
    if (!record) throw new AppError("Posting failed", 409, "LEDGER_POSTING_FAILED");
    records.push(record as LedgerEntry);
  }
  return records;
}

export async function accountBalanceInTransaction(
  tx: LedgerTransaction,
  accountId: string,
  currency: string,
): Promise<number> {
  if (!["USD", "EUR", "RUB"].includes(currency))
    throw new AppError("Choose a ledger currency", 400, "LEDGER_CURRENCY_REQUIRED");
  const rows = await tx
    .select({ amount: sql<string>`coalesce(sum(${ledgerEntries.amount}), 0)::text` })
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.accountId, accountId), eq(ledgerEntries.currency, currency)));
  const balance = Number(rows[0]?.amount ?? 0);
  if (!Number.isSafeInteger(balance))
    throw new AppError("Ledger balance exceeds supported range", 409, "LEDGER_BALANCE_RANGE");
  return balance;
}

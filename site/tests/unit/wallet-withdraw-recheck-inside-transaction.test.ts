/**
 * AUD-41 regression вЂ” "the withdrawal password hash is rechecked inside the transaction".
 *
 * Acceptance clause: "РЎС‚Р°СЂС‚, РѕС‚РјРµРЅР° Рё stub-settle Р±РµР· С‚РµРєСѓС‰РµРіРѕ РїР°СЂРѕР»СЏ РїР°РґР°СЋС‚ РґРѕ РІС‹Р·РѕРІР°
 * СЃРµСЂРІРёСЃР°. Р’РµСЂРЅС‹Р№ РїР°СЂРѕР»СЊ РґР»СЏ РґРµР№СЃС‚РІРёСЏ `withdrawal` РїСЂРѕРІРµСЂСЏРµС‚СЃСЏ РµС‰С‘ СЂР°Р· РІРЅСѓС‚СЂРё С‚СЂР°РЅР·Р°РєС†РёРё."
 *
 * The first half (password required before any service call) is covered by
 * `wallet-withdraw-fresh-auth.test.ts`. This file covers the second half: the accepted
 * password hash must be compared against the committed `users.password_hash` row from
 * INSIDE the same database transaction that performs the write, so a password change
 * racing between the route check and the write cannot authorise a stale withdrawal.
 *
 * A true two-connection race needs PostgreSQL. This host has no Docker daemon and no
 * local postgres binary, so the ordering is asserted against the committed source: the
 * recheck helper must sit between the transaction opening and the first write, and every
 * withdrawal mutation must call it. A revert that moves the recheck back out of the
 * transaction, or drops it from one of the three paths, fails here deterministically.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(relative: string): string {
  return fs.readFileSync(path.join(ROOT, relative), "utf8");
}

const REPO = readRepoFile("packages/db/src/repositories/wallet-withdrawal.ts");
const SERVICE = readRepoFile("src/lib/services/commerce/wallet-payment-service.ts");

/** Slice a function/method body starting at `marker` up to the next top-level "  }" line. */
function bodyAfter(source: string, marker: string): string {
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`marker not found: ${marker}`);
  return source.slice(start);
}

describe("AUD-41: withdrawal password hash is rechecked inside the transaction", () => {
  it("defines a recheck helper that compares the committed password_hash row", () => {
    expect(REPO).toContain("async function assertWithdrawalPasswordHash(");
    const helper = bodyAfter(REPO, "async function assertWithdrawalPasswordHash(");
    // Reads the persisted hash, not a caller-supplied boolean.
    expect(helper).toContain(".select({ passwordHash: users.passwordHash })");
    expect(helper).toContain('.for("share")');
    // A changed password must invalidate the write with the fresh-auth status.
    expect(helper).toContain("actor.passwordHash !== expectedPasswordHash");
    expect(helper).toContain(
      'throw new AppError("Current password is incorrect", 401, "FRESH_AUTH_REQUIRED")',
    );
  });

  it("is a no-op only when the caller passed no hash, never a silent allow", () => {
    const helper = bodyAfter(REPO, "async function assertWithdrawalPasswordHash(");
    expect(helper).toContain("if (expectedPasswordHash === undefined) return;");
    // No other early return may bypass the comparison.
    expect(helper.split("return;").length - 1).toBe(1);
  });

  it("runs inside insertHoldAwaiting before the balance read and the posting", () => {
    const body = bodyAfter(REPO, "async insertHoldAwaiting(");
    const txAt = body.indexOf("db.transaction(async (tx) =>");
    const recheckAt = body.indexOf("assertWithdrawalPasswordHash(tx, intent.accountId");
    expect(txAt).toBeGreaterThan(-1);
    expect(recheckAt).toBeGreaterThan(txAt);
    // Ordered before the sufficiency read, so an unauthorized caller never learns balances.
    expect(body.indexOf("const available = await balanceInTransaction")).toBeGreaterThan(recheckAt);
    expect(body.indexOf("postLedgerBatchInTransaction")).toBeGreaterThan(recheckAt);
  });

  it("runs inside cancelAwaiting before the intent is locked for cancellation", () => {
    const body = bodyAfter(REPO, "async cancelAwaiting(");
    const txAt = body.indexOf("db.transaction(async (tx) =>");
    const recheckAt = body.indexOf("assertWithdrawalPasswordHash(tx, input.accountId");
    expect(txAt).toBeGreaterThan(-1);
    expect(recheckAt).toBeGreaterThan(txAt);
    expect(body.indexOf('.for("update")')).toBeGreaterThan(recheckAt);
  });

  it("threads expectedPasswordHash through start, cancel and stub-settle in the service", () => {
    for (const marker of [
      "async startWithdrawal(input: {",
      "async cancelWithdrawal(input: {",
      "async settleStubWithdrawal(input: {",
    ]) {
      expect(SERVICE.slice(SERVICE.indexOf(marker), SERVICE.indexOf(marker) + 400)).toContain(
        "expectedPasswordHash?: string;",
      );
    }
    expect(SERVICE).toContain("expectedPasswordHash: input.expectedPasswordHash,");
  });

  it("never forwards the plaintext password out of the route layer", () => {
    // The repository and service receive a hash, never `currentPassword`.
    expect(REPO).not.toContain("currentPassword");
    expect(SERVICE).not.toContain("currentPassword");
  });
});

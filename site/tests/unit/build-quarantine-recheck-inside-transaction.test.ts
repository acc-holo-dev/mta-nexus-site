/**
 * AUD-36 regression - "quarantine/restore recheck the password hash inside the transaction".
 *
 * Acceptance clause: quarantine and restore must not commit unless the same password hash
 * has been verified again inside their own transaction.
 *
 * The route keeps its single pre-branch `confirmStaffActionPassword` call. This file covers
 * the part that decision added: the hash accepted there must be compared against the
 * committed `users.password_hash` row from INSIDE the same transaction that writes the
 * build, so a password changed between the handler check and the write cannot authorise a
 * stale quarantine or restore.
 *
 * A true two-connection race needs PostgreSQL. This host has no Docker daemon and no local
 * postgres binary, so the ordering is asserted against the committed source: the recheck
 * helper must sit inside each transaction before the first write, and the service and route
 * must thread the hash into both lifecycle paths. A revert that moves the recheck back out
 * of the transaction, or drops it from quarantine/restore, fails here deterministically.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(relative: string): string {
  return fs.readFileSync(path.join(ROOT, relative), "utf8");
}

const REPO = readRepoFile("packages/db/src/repositories/builds-lifecycle.ts");
const SERVICE = readRepoFile("src/lib/services/commerce/product-service.ts");
const ROUTE = readRepoFile("src/app/api/admin/actions/route.ts");

const HELPER = "export async function assertBuildLifecyclePasswordHash(";
const QUARANTINE = "export async function quarantinePublishedAndRefreshProduct(";
const RESTORE = "export async function restoreQuarantinedAndRefreshProduct(";
const RECHECK = "assertBuildLifecyclePasswordHash(tx, audit.actorId, expectedPasswordHash)";

/** Slice from `start` up to the next `end` marker; an empty `end` runs to the file end. */
function sliceBetween(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  if (from === -1) throw new Error(`marker not found: ${start}`);
  const to = end ? source.indexOf(end, from + start.length) : -1;
  return to === -1 ? source.slice(from) : source.slice(from, to);
}

describe("AUD-36: quarantine/restore hash is rechecked inside the transaction", () => {
  it("defines a recheck helper that compares the committed password_hash row", () => {
    expect(REPO).toContain(HELPER);
    const helper = sliceBetween(REPO, HELPER, QUARANTINE);
    // Reads the persisted hash, not a caller-supplied boolean.
    expect(helper).toContain(".select({ passwordHash: users.passwordHash })");
    expect(helper).toContain('.for("update")');
    // A changed password must invalidate the write with the fresh-auth status.
    expect(helper).toContain("actor.passwordHash !== expectedPasswordHash");
    expect(helper).toContain(
      'throw new AppError("Current password is incorrect", 401, "FRESH_AUTH_REQUIRED")',
    );
  });

  it("is a no-op only when the caller passed no hash, never a silent allow", () => {
    const helper = sliceBetween(REPO, HELPER, QUARANTINE);
    expect(helper).toContain("if (expectedPasswordHash === undefined) return;");
    // No other early return may bypass the comparison.
    expect(helper.split("return;").length - 1).toBe(1);
  });

  it("runs inside the quarantine transaction before the build, product and audit writes", () => {
    const body = sliceBetween(REPO, QUARANTINE, RESTORE);
    const txAt = body.indexOf("db.transaction(async (tx) =>");
    const recheckAt = body.indexOf(RECHECK);
    expect(txAt).toBeGreaterThan(-1);
    expect(recheckAt).toBeGreaterThan(txAt);
    // No write may commit before the hash is compared against the persisted row.
    expect(body.indexOf(".update(builds)")).toBeGreaterThan(recheckAt);
    expect(body.indexOf(".update(products)")).toBeGreaterThan(recheckAt);
    expect(body.indexOf(".insert(auditEvents)")).toBeGreaterThan(recheckAt);
  });

  it("runs inside the restore transaction before the build, product and audit writes", () => {
    const body = sliceBetween(REPO, RESTORE, "");
    const txAt = body.indexOf("db.transaction(async (tx) =>");
    const recheckAt = body.indexOf(RECHECK);
    expect(txAt).toBeGreaterThan(-1);
    expect(recheckAt).toBeGreaterThan(txAt);
    expect(body.indexOf(".update(builds)")).toBeGreaterThan(recheckAt);
    expect(body.indexOf(".update(products)")).toBeGreaterThan(recheckAt);
    expect(body.indexOf(".insert(auditEvents)")).toBeGreaterThan(recheckAt);
  });

  it("threads the accepted hash through both service methods into the repository call", () => {
    const quarantine = sliceBetween(
      SERVICE,
      "async quarantineBuild(",
      "async restoreQuarantinedBuild(",
    );
    const restore = sliceBetween(SERVICE, "async restoreQuarantinedBuild(", "async retireBuild(");
    for (const body of [quarantine, restore]) {
      expect(body).toContain("expectedPasswordHash?: string;");
      expect(body).toContain("input.expectedPasswordHash,");
    }
  });

  it("passes the accepted hash from the admin/actions route into both lifecycle calls", () => {
    const quarantine = sliceBetween(
      ROUTE,
      "productService.quarantineBuild(",
      "productService.restoreQuarantinedBuild(",
    );
    const restore = sliceBetween(ROUTE, "productService.restoreQuarantinedBuild(", "} else if (");
    expect(quarantine).toContain("expectedPasswordHash,");
    expect(restore).toContain("expectedPasswordHash,");
  });

  it("never forwards the plaintext password out of the route layer", () => {
    // The repository and service receive a hash, never `currentPassword`.
    expect(REPO).not.toContain("currentPassword");
    expect(SERVICE).not.toContain("currentPassword");
  });
});

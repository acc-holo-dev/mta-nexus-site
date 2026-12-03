import type { AuditEvent, Build } from "@nexus/domain";
import {
  AppError,
  classifyBuildAvailability,
  noticeStoredMessages,
  noticeStoredTitles,
  unavailableBuildSupportHref,
} from "@nexus/domain";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "../client";
import {
  auditEvents,
  buildIncidentNotificationDeliveries,
  builds,
  products,
  users,
} from "../schema";
import type { ResourceTransaction } from "../transaction";
import {
  buildLifecycleNoticeSeed,
  notifyProductManagersWithin,
  publisherBuildHref,
} from "./build-publisher-notices";
import { safePublishedBuildCondition, trustedCleanScanCondition } from "./build-safety";
import { lockInitiatingSession } from "./initiating-session";
import {
  assertBuildModerationAuthority,
  assertProductMutationAuthority,
} from "./product-mutation-authority";

/** Explain an unavailable build without inventing download access. */
export function unavailableBuildGuidance(input: {
  productId: string;
  buildId: string;
  status: string;
}) {
  const availability = classifyBuildAvailability(input.status);
  return {
    availability,
    downloadBlocked: availability !== "available",
    supportHref: unavailableBuildSupportHref(),
    supportContext: { productId: input.productId, buildId: input.buildId },
    // Quarantine restore of a previously published clean build may republish;
    // author archive restore never does.
    autoPublishedOnRestore: false,
  };
}

export async function retireAndRefreshProduct(
  id: string,
  expectedStatus: Build["status"],
  audit: Omit<AuditEvent, "createdAt">,
): Promise<Build | null> {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({ productId: builds.productId })
      .from(builds)
      .where(eq(builds.id, id))
      .limit(1);
    if (!target) return null;
    const [parent] = await tx
      .select({
        id: products.id,
        status: products.status,
        authorId: products.authorId,
        organizationId: products.organizationId,
        metadataReviewRequired: products.metadataReviewRequired,
      })
      .from(products)
      .where(eq(products.id, target.productId))
      .limit(1)
      .for("no key update");
    if (!parent) return null;
    await assertProductMutationAuthority(tx, parent, audit.actorId);

    const rows = await tx
      .update(builds)
      .set({ status: "retired" })
      .where(and(eq(builds.id, id), eq(builds.status, expectedStatus)))
      .returning();
    const retired = rows[0];
    if (!retired) return null;

    const lockedProduct = await tx
      .update(products)
      .set({ updatedAt: sql`${products.updatedAt}` })
      .where(eq(products.id, retired.productId))
      .returning({ id: products.id });
    if (!lockedProduct[0]) {
      throw new Error("Build product disappeared during retirement");
    }

    const fallback = await tx
      .select({ version: builds.version })
      .from(builds)
      .where(and(safePublishedBuildCondition(retired.productId), ne(builds.id, retired.id)))
      .orderBy(desc(builds.createdAt), desc(builds.id))
      .limit(1);
    const pending = await tx
      .select({ version: builds.version })
      .from(builds)
      .where(and(eq(builds.productId, retired.productId), eq(builds.status, "pending_review")))
      .orderBy(desc(builds.createdAt), desc(builds.id))
      .limit(1);
    await tx
      .update(products)
      .set(
        parent.status === "archived" || parent.status === "suspended"
          ? { updatedAt: new Date() }
          : fallback[0] && !parent.metadataReviewRequired
            ? { currentVersion: fallback[0].version, status: "published", updatedAt: new Date() }
            : pending[0]
              ? {
                  currentVersion: pending[0].version,
                  status: "pending_review",
                  updatedAt: new Date(),
                }
              : { status: "draft", updatedAt: new Date() },
      )
      .where(eq(products.id, retired.productId));

    await tx.insert(auditEvents).values({ ...audit, createdAt: new Date() });
    return retired as unknown as Build;
  });
}

/**
 * AUD-36: quarantine and restore recheck the staff_action password hash inside the very
 * transaction that writes, so a password change committed between the handler check and
 * this write cannot authorise the lifecycle mutation with a stale proof.
 */
export async function assertBuildLifecyclePasswordHash(
  tx: ResourceTransaction,
  actorId: string,
  expectedPasswordHash: string | undefined,
): Promise<void> {
  if (expectedPasswordHash === undefined) return;
  const [actor] = await tx
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, actorId))
    .limit(1)
    .for("update");
  if (!actor?.passwordHash || actor.passwordHash !== expectedPasswordHash) {
    throw new AppError("Current password is incorrect", 401, "FRESH_AUTH_REQUIRED");
  }
}

export async function quarantinePublishedAndRefreshProduct(
  id: string,
  actorId: string,
  reason: string,
  audit: Omit<AuditEvent, "createdAt">,
  currentToken: string,
  options: { notifyAffectedDownloaders?: boolean } = {},
  /** AUD-36 staff HTTP path supplies this; omitted only for legacy direct callers. */
  expectedPasswordHash?: string,
): Promise<Build | null> {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({ productId: builds.productId })
      .from(builds)
      .where(eq(builds.id, id))
      .limit(1);
    if (!target) return null;
    const [parent] = await tx
      .select({
        id: products.id,
        title: products.title,
        status: products.status,
        authorId: products.authorId,
        organizationId: products.organizationId,
        metadataReviewRequired: products.metadataReviewRequired,
      })
      .from(products)
      .where(eq(products.id, target.productId))
      .limit(1)
      .for("no key update");
    if (!parent) return null;
    await assertBuildModerationAuthority(tx, audit.actorId);
    await assertBuildLifecyclePasswordHash(tx, audit.actorId, expectedPasswordHash);
    await lockInitiatingSession(tx, audit.actorId, currentToken);

    const now = new Date();
    const rows = await tx
      .update(builds)
      .set({
        status: "quarantined",
        quarantinePreviousStatus: "published",
        quarantineReason: reason,
        quarantinedAt: now,
        quarantinedBy: actorId,
      })
      .where(and(eq(builds.id, id), eq(builds.status, "published")))
      .returning();
    const quarantined = rows[0];
    if (!quarantined) return null;

    const productRows = await tx
      .update(products)
      .set({ updatedAt: sql`${products.updatedAt}` })
      .where(eq(products.id, quarantined.productId))
      .returning({ id: products.id, status: products.status });
    const product = productRows[0];
    if (!product) {
      throw new Error("Build product disappeared during quarantine");
    }

    const fallback = await tx
      .select({ version: builds.version })
      .from(builds)
      .where(safePublishedBuildCondition(quarantined.productId))
      .orderBy(desc(builds.createdAt), desc(builds.id))
      .limit(1);

    if (product.status === "published") {
      await tx
        .update(products)
        .set(
          fallback[0]
            ? {
                currentVersion: fallback[0].version,
                status: "published",
                updatedAt: now,
              }
            : { status: "draft", updatedAt: now },
        )
        .where(eq(products.id, quarantined.productId));
    } else if (fallback[0]) {
      await tx
        .update(products)
        .set({ currentVersion: fallback[0].version, updatedAt: now })
        .where(eq(products.id, quarantined.productId));
    }

    await tx.insert(auditEvents).values({
      ...audit,
      createdAt: now,
      details: {
        ...((audit.details as Record<string, unknown> | undefined) ?? {}),
        notifyAffectedDownloaders: options.notifyAffectedDownloaders === true,
      },
    });
    await notifyProductManagersWithin(tx, {
      authorId: parent.authorId,
      organizationId: parent.organizationId,
      title: noticeStoredTitles.resourceBuildQuarantined,
      message: noticeStoredMessages.resourceBuildQuarantined,
      link: publisherBuildHref(quarantined.productId, quarantined.id),
      data: {
        kind: "build_lifecycle",
        event: "quarantined",
        resourceTitle: parent.title,
        version: quarantined.version,
        productId: quarantined.productId,
        buildId: quarantined.id,
      },
      noticeSeed: buildLifecycleNoticeSeed("quarantined", quarantined.id, audit.id),
      producer: "build_quarantine",
    });
    if (options.notifyAffectedDownloaders === true) {
      // SEC-002: enqueue durable fanout only when moderators explicitly request it.
      await tx.insert(buildIncidentNotificationDeliveries).values({
        buildId: quarantined.id,
        productId: quarantined.productId,
        version: quarantined.version,
        createdAt: now,
      });
    }
    return quarantined as unknown as Build;
  });
}

export async function restoreQuarantinedAndRefreshProduct(
  id: string,
  audit: Omit<AuditEvent, "createdAt">,
  currentToken: string,
  /** AUD-36 staff HTTP path supplies this; omitted only for legacy direct callers. */
  expectedPasswordHash?: string,
): Promise<Build | null> {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({ productId: builds.productId })
      .from(builds)
      .where(eq(builds.id, id))
      .limit(1);
    if (!target) return null;
    const [parent] = await tx
      .select({
        id: products.id,
        title: products.title,
        status: products.status,
        authorId: products.authorId,
        organizationId: products.organizationId,
        metadataReviewRequired: products.metadataReviewRequired,
      })
      .from(products)
      .where(eq(products.id, target.productId))
      .limit(1)
      .for("no key update");
    if (!parent) return null;
    await assertBuildModerationAuthority(tx, audit.actorId);
    await assertBuildLifecyclePasswordHash(tx, audit.actorId, expectedPasswordHash);
    await lockInitiatingSession(tx, audit.actorId, currentToken);

    const now = new Date();
    const rows = await tx
      .update(builds)
      .set({
        status: "published",
        quarantinePreviousStatus: null,
        quarantineReason: null,
        quarantinedAt: null,
        quarantinedBy: null,
      })
      .where(
        and(
          eq(builds.id, id),
          eq(builds.status, "quarantined"),
          eq(builds.quarantinePreviousStatus, "published"),
          trustedCleanScanCondition(),
        ),
      )
      .returning();
    const restored = rows[0];
    if (!restored) return null;

    const productRows = await tx
      .update(products)
      .set({ updatedAt: sql`${products.updatedAt}` })
      .where(eq(products.id, restored.productId))
      .returning({ id: products.id, status: products.status });
    const product = productRows[0];
    if (!product) {
      throw new Error("Build product disappeared during quarantine restore");
    }

    const latestPublished = await tx
      .select({ version: builds.version })
      .from(builds)
      .where(safePublishedBuildCondition(restored.productId))
      .orderBy(desc(builds.createdAt), desc(builds.id))
      .limit(1);
    if (!latestPublished[0]) {
      throw new Error("Restored build disappeared from safe publication scope");
    }

    await tx
      .update(products)
      .set(
        (product.status === "draft" || product.status === "published") &&
          !parent.metadataReviewRequired
          ? {
              currentVersion: latestPublished[0].version,
              status: "published",
              updatedAt: now,
            }
          : {
              currentVersion: latestPublished[0].version,
              updatedAt: now,
            },
      )
      .where(eq(products.id, restored.productId));

    await tx.insert(auditEvents).values({ ...audit, createdAt: now });
    await notifyProductManagersWithin(tx, {
      authorId: parent.authorId,
      organizationId: parent.organizationId,
      title: noticeStoredTitles.resourceBuildRestored,
      message: noticeStoredMessages.resourceBuildRestored,
      link: publisherBuildHref(restored.productId, restored.id),
      data: {
        kind: "build_lifecycle",
        event: "restored",
        resourceTitle: parent.title,
        version: restored.version,
        productId: restored.productId,
        buildId: restored.id,
      },
      noticeSeed: buildLifecycleNoticeSeed("restored", restored.id, audit.id),
      producer: "build_quarantine_restore",
    });
    return restored as unknown as Build;
  });
}

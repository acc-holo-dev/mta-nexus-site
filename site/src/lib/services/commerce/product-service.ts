import {
  buildRepository,
  buildReviewDownloadRepository,
  productLifecycleRepository,
  productRepository,
  resourceDownloadAuthorizationRepository,
} from "@nexus/db";
import type {
  Build,
  BuildPackageEvidence,
  NexusDomainEvent,
  Product,
  ProductType,
  ResourceLifecycleAction,
  User,
} from "@nexus/domain";
import {
  AppError,
  eventBus,
  ForbiddenError,
  NotFoundError,
  normalizeResourceVersionForStorage,
} from "@nexus/domain";
import { can, generateId } from "@nexus/security";
import { buildProductDependencyResolution } from "../../../features/resources/product-dependency-resolution";
import {
  mapPublicResourceAttribution,
  type PublicResourceAttribution,
} from "../../../features/resources/public-resource-attribution";
import {
  buildReverseDependencySummary,
  reverseDependencyLimits,
} from "../../../features/resources/reverse-dependency-summary";
import { isUniqueConstraintViolation } from "../../platform/postgres-error";
import { isWalletEngineEnabled } from "./wallet-payment-service";

export type { PublicResourceAttribution };

/**
 * The database mutation and audit are already durable before the event
 * notification. A delivery failure must not cause callers to delete assets
 * still referenced by the newly persisted build or retry the entire write.
 */
async function publishCommittedEvent(factory: () => NexusDomainEvent): Promise<void> {
  let event: NexusDomainEvent | undefined;
  try {
    event = factory();
    await eventBus.publish(event);
  } catch {
    console.error("Nexus committed write succeeded but event dispatch failed", {
      eventType: event?.type ?? "unknown",
      aggregateType: event?.aggregateType ?? "unknown",
      aggregateId: event?.aggregateId ?? "unknown",
    });
  }
}

export interface ProductFilters {
  query?: string;
  type?: ProductType;
  tags?: string[];
  minPrice?: number;
  maxPrice?: number;
  sort?: "popular" | "newest" | "price_asc" | "price_desc" | "rating" | "relevance";
  featuredOnly?: boolean;
  limit?: number;
  offset?: number;
}

export class ProductService {
  async transitionResource(
    productId: string,
    input: { action: ResourceLifecycleAction; expectedUpdatedAt: string; reason: string },
    actor: User,
  ) {
    return productLifecycleRepository.transition({
      productId,
      actorId: actor.id,
      action: input.action,
      expectedUpdatedAt: new Date(input.expectedUpdatedAt),
      reason: input.reason,
      auditId: generateId("aud"),
      allowPaid: isWalletEngineEnabled(),
    });
  }

  async getResourceLifecycleHistory(productId: string, actor: User) {
    if (!(await this.getManagedProduct(productId, actor)))
      throw new NotFoundError("Product", productId);
    return productLifecycleRepository.history(productId, actor);
  }

  async listManagedProducts(actor: User, status?: Product["status"], page = 1) {
    return productRepository.pageManaged(actor, status, page, {
      allowPaid: isWalletEngineEnabled(),
    });
  }

  async getManagedProduct(id: string, actor: User) {
    return productRepository.findManaged(id, actor, {
      allowPaid: isWalletEngineEnabled(),
    });
  }

  async getManagedHistory(id: string, actor: User, page = 1) {
    const product = await this.getManagedProduct(id, actor);
    if (!product) throw new NotFoundError("Product", id);
    return buildRepository.pageHistory(product.id, page);
  }

  async updateProductDetails(
    id: string,
    details: Pick<Product, "title" | "shortDescription" | "description" | "tags">,
    actor: User,
    expectedUpdatedAt?: Date,
  ) {
    const allowPaid = isWalletEngineEnabled();
    const product = await productRepository.updateManagedDetails(
      id,
      actor,
      details,
      {
        id: generateId("aud"),
        actorId: actor.id,
        actorType: actor.role === "admin" ? "admin" : "user",
        action: "product.details_updated",
        targetId: id,
        targetType: "product",
        details: { fields: ["title", "shortDescription", "description", "tags"] },
      },
      expectedUpdatedAt,
      { allowPaid },
    );
    if (!product) {
      // Reveal a revision conflict only while the actor still has management access.
      if (expectedUpdatedAt && (await productRepository.findManaged(id, actor, { allowPaid }))) {
        throw new AppError(
          "Resource details changed; reload before saving",
          409,
          "PRODUCT_METADATA_CONFLICT",
        );
      }
      throw new NotFoundError("Product", id);
    }
    return product;
  }

  async canManageProduct(
    product: Product,
    actor: User,
    _action: "product.update" | "build.release" | "build.retire" = "product.update",
  ): Promise<boolean> {
    return productRepository.hasManagementAccess(product.id, actor);
  }

  async listProducts(filters: ProductFilters = {}): Promise<Product[]> {
    const walletCatalog = isWalletEngineEnabled();
    return productRepository.list({
      type: filters.type,
      featuredOnly: filters.featuredOnly,
      // Free beta stays free-only unless the wallet engine exposes paid single_server.
      minPrice: walletCatalog ? filters.minPrice : 0,
      maxPrice: walletCatalog ? filters.maxPrice : 0,
      includeWalletPaidSingleServer: walletCatalog,
      sort: filters.sort,
      query: filters.query,
      limit: filters.limit,
      offset: filters.offset,
    });
  }

  async listPublicPage(
    filters: Omit<ProductFilters, "limit" | "offset"> & {
      page: number;
      pageSize: number;
    },
  ): Promise<{ products: Product[]; hasMore: boolean }> {
    const pageSize = Number.isFinite(filters.pageSize)
      ? Math.min(Math.max(Math.floor(filters.pageSize), 1), 100)
      : 24;
    const page = Number.isFinite(filters.page)
      ? Math.min(Math.max(Math.floor(filters.page), 1), 1000)
      : 1;
    const rows = await this.listProducts({
      ...filters,
      limit: pageSize + 1,
      offset: (page - 1) * pageSize,
    });
    return { products: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
  }

  /** Batch public author/org labels for catalogue surfaces without N+1 or private fields. */
  async getPublicAttributions(
    products: readonly Pick<Product, "id">[],
  ): Promise<Map<string, PublicResourceAttribution>> {
    const rows = await productRepository.publicAttributionsFor(products.map((item) => item.id));
    const byId = new Map<string, PublicResourceAttribution>();
    for (const row of rows) {
      byId.set(row.productId, mapPublicResourceAttribution(row));
    }
    return byId;
  }

  async getPublicAttribution(productId: string): Promise<PublicResourceAttribution | null> {
    const [row] = await productRepository.publicAttributionsFor([productId]);
    return row ? mapPublicResourceAttribution(row) : null;
  }

  async getProductBySlug(slug: string): Promise<Product | null> {
    const product = await productRepository.findBySlug(slug);
    if (product?.status !== "published") {
      return null;
    }
    if (product.price !== 0) {
      if (!isWalletEngineEnabled() || product.licenseModel !== "single_server") return null;
    }
    const build = await buildRepository.findLatestPublishedByProduct(product.id);
    return build ? product : null;
  }

  async getProductPreviewBySlug(slug: string, actor: User | null): Promise<Product | null> {
    return (await this.getProductDetailAccessBySlug(slug, actor))?.product ?? null;
  }

  async findCreatedDraftForReplay(
    slug: string,
    actor: User,
    currentToken: string,
  ): Promise<Product | null> {
    return productRepository.findCreatedDraftForReplay(slug, actor.id, currentToken, {
      allowPaid: isWalletEngineEnabled(),
    });
  }

  async getProductDetailAccessBySlug(
    slug: string,
    actor: User | null,
  ): Promise<{ product: Product; isPublic: boolean } | null> {
    const product = await productRepository.findBySlug(slug);
    if (!product) return null;
    if (product.price !== 0) {
      // Legacy/non-wallet paid stays dark on public preview. Managed editing uses
      // getManagedProduct. Wallet-eligible single_server lines are visible when the
      // engine is on (published) or to managers (draft).
      if (!isWalletEngineEnabled() || product.licenseModel !== "single_server") {
        return null;
      }
    }
    if (
      product.status === "published" &&
      (await buildRepository.findLatestPublishedByProduct(product.id))
    ) {
      return { product, isPublic: true };
    }
    if (!actor) return null;

    return (await this.canManageProduct(product, actor)) ? { product, isPublic: false } : null;
  }

  async getProductById(id: string): Promise<Product | null> {
    const product = await productRepository.findById(id);
    if (product?.status !== "published") {
      return null;
    }
    // Paid listings stay off the public market, but ID lookups must still
    // surface published paid metadata so /acquire can fail closed.
    if (product.price !== 0) {
      return product;
    }
    const build = await buildRepository.findLatestPublishedByProduct(product.id);
    return build ? product : null;
  }

  /** Unfiltered record read for authenticated HTTP commands (download, link auth). */
  findProductRecord(id: string) {
    return productRepository.findById(id);
  }

  async getProductBuilds(productId: string, includeNonPublic = false): Promise<Build[]> {
    return includeNonPublic
      ? buildRepository.listByProduct(productId)
      : buildRepository.listPublishedByProduct(productId);
  }

  async getDependencyResolution(product: Pick<Product, "slug" | "compatibility">) {
    const declared = product.compatibility.dependencies ?? [];
    if (declared.length === 0) {
      return buildProductDependencyResolution(product, []);
    }

    const publishedDependencies = await productRepository.findPublishedFreeBySlugs(declared, {
      includeWalletPaidSingleServer: isWalletEngineEnabled(),
    });
    return buildProductDependencyResolution(product, publishedDependencies);
  }

  async getReverseDependencySummary(productSlug: string) {
    const dependents = await productRepository.listPublishedFreeDependingOnSlug(
      productSlug,
      reverseDependencyLimits.query,
      { includeWalletPaidSingleServer: isWalletEngineEnabled() },
    );
    return buildReverseDependencySummary(productSlug, dependents);
  }

  async createProduct(
    input: Omit<
      Product,
      "id" | "ratingAverage" | "ratingCount" | "salesCount" | "createdAt" | "updatedAt"
    >,
    actor: User,
    currentToken: string,
  ): Promise<Product> {
    const walletPaid =
      isWalletEngineEnabled() &&
      input.price > 0 &&
      input.licenseModel === "single_server" &&
      ["USD", "EUR", "RUB"].includes(input.currency);
    if (input.price !== 0 && !walletPaid) {
      throw new AppError(
        "Paid resource create is limited to single-server listings when the site wallet engine is on",
        422,
        "PAID_RESOURCES_DISABLED",
      );
    }
    if (walletPaid && (!Number.isSafeInteger(input.price) || input.price > 100_000_000)) {
      throw new AppError("Paid resource price is out of range", 400, "PRODUCT_METADATA_INVALID");
    }

    if (!can(actor, "product.create")) {
      throw new ForbiddenError("You must have developer privileges to create products");
    }

    const id = generateId("prd");
    const price = walletPaid ? input.price : 0;
    const currency = walletPaid ? input.currency : "USD";
    const licenseModel = walletPaid ? "single_server" : "unlimited";
    const product = await productRepository.createWithAudit(
      {
        ...input,
        id,
        authorId: actor.id,
        price,
        currency,
        licenseModel,
        ratingAverage: 0,
        ratingCount: 0,
        salesCount: 0,
      },
      {
        id: generateId("aud"),
        actorId: actor.id,
        actorType: "user",
        action: "product.created",
        targetId: id,
        targetType: "product",
        details: { title: input.title, price, licenseModel },
      },
      currentToken,
    );

    await publishCommittedEvent(() => ({
      id: generateId("evt"),
      type: "product.created",
      version: 1,
      timestamp: new Date().toISOString(),
      actor: { id: actor.id, type: "user" },
      aggregateId: id,
      aggregateType: "product",
      payload: {
        productId: id,
        title: product.title,
        authorId: actor.id,
        type: product.type,
        price: product.price,
      },
    }));

    return product;
  }

  async assertCanReleaseBuild(productId: string, actor: User): Promise<Product> {
    const product = await productRepository.findById(productId);
    if (!product) throw new NotFoundError("Product", productId);
    const walletPaid =
      isWalletEngineEnabled() && product.price > 0 && product.licenseModel === "single_server";
    if (product.price !== 0 && !walletPaid) {
      throw new AppError(
        "Build releases for paid resources require the site wallet engine and a single-server listing",
        422,
        "PAID_RESOURCES_DISABLED",
      );
    }
    if (!(await this.canManageProduct(product, actor, "build.release"))) {
      throw new ForbiddenError("Not authorized to publish builds for this product");
    }
    if (product.status === "archived" || product.status === "suspended") {
      throw new AppError(
        "Restore the resource before uploading a version",
        409,
        "PRODUCT_STATE_CHANGED",
      );
    }
    return product;
  }

  async recoverPendingBuildUpload(
    input: Pick<
      Build,
      | "productId"
      | "version"
      | "sha256Hash"
      | "fileSizeBytes"
      | "fileName"
      | "mimeType"
      | "releaseNotes"
      | "mtaVersionTarget"
    >,
    actor: User,
  ): Promise<Build | null> {
    // Permissions can change while scanning or uploading; do not reuse preflight access.
    await this.assertCanReleaseBuild(input.productId, actor);
    return buildRepository.findExactPendingRetry({
      ...input,
      // OPS-19: match stored uniqueness key (optional leading `v` already stripped for new releases).
      version: normalizeResourceVersionForStorage(input.version),
    });
  }

  async releaseBuild(
    input: {
      productId: string;
      version: string;
      releaseNotes?: string;
      mtaVersionTarget?: string;
      storageKey: string;
      sha256Hash: string;
      fileSizeBytes: number;
      fileName: string;
      mimeType: string;
      scanStatus: Build["scanStatus"];
      scanner?: string;
      scannedAt?: Date;
      packageEvidence?: BuildPackageEvidence;
    },
    actor: User,
    currentToken: string,
  ): Promise<Build> {
    const product = await this.assertCanReleaseBuild(input.productId, actor);
    // OPS-19: new releases store the uniqueness key without optional leading `v`.
    // Historical published rows are not rewritten; duplicate identity still maps to BUILD_VERSION_EXISTS.
    const version = normalizeResourceVersionForStorage(input.version);

    const buildId = generateId("bld");
    const auditId = generateId("aud");
    let build: Build;
    try {
      build = await buildRepository.submitForReview(
        {
          id: buildId,
          productId: input.productId,
          version,
          releaseNotes: input.releaseNotes,
          mtaVersionTarget: input.mtaVersionTarget,
          status: "pending_review",
          storageKey: input.storageKey,
          sha256Hash: input.sha256Hash,
          fileSizeBytes: input.fileSizeBytes,
          fileName: input.fileName,
          mimeType: input.mimeType,
          scanStatus: input.scanStatus,
          scanner: input.scanner,
          scannedAt: input.scannedAt,
          // Signing is a separate release-pipeline step; never claim a user upload is signed.
          isSigned: false,
          packageEvidence: input.packageEvidence,
        },
        {
          id: auditId,
          actorId: actor.id,
          actorType: "user",
          action: "build.submitted_for_review",
          targetId: buildId,
          targetType: "build",
          details: { productId: product.id, version },
        },
        currentToken,
      );
    } catch (error: unknown) {
      if (isUniqueConstraintViolation(error, ["builds_product_version_idx"])) {
        throw new AppError("This resource version already exists", 409, "BUILD_VERSION_EXISTS");
      }
      throw error;
    }

    await publishCommittedEvent(() => ({
      id: generateId("evt"),
      type: "build.submitted_for_review",
      version: 1,
      timestamp: new Date().toISOString(),
      actor: { id: actor.id, type: "user" },
      aggregateId: buildId,
      aggregateType: "build",
      payload: {
        buildId,
        productId: product.id,
        version,
        hash: input.sha256Hash,
      },
    }));

    return build;
  }
  async reviewBuild(
    input: {
      buildId: string;
      decision: "approve" | "reject";
      notes?: string;
      expectedRevision: number;
      /** FLOW-22: hash proven at HTTP; rechecked inside the moderation transaction. */
      expectedPasswordHash?: string;
    },
    actor: User,
    currentToken: string,
  ): Promise<Build> {
    if (!can(actor, "admin.moderation")) {
      throw new ForbiddenError("Moderator privilege is required to review builds");
    }
    if (!input.expectedPasswordHash) {
      throw new AppError("Current password is required", 401, "FRESH_AUTH_REQUIRED");
    }

    const build = await buildRepository.findById(input.buildId);
    if (!build) throw new NotFoundError("Build", input.buildId);
    if (build.status !== "pending_review") {
      throw new AppError("Only pending builds can be reviewed", 409, "BUILD_NOT_PENDING_REVIEW");
    }

    if (
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision < 1 ||
      build.revision !== input.expectedRevision
    ) {
      throw new AppError("Build changed; reload before reviewing", 409, "BUILD_REVISION_CONFLICT");
    }
    const product = await productRepository.findById(build.productId);
    if (!product) throw new NotFoundError("Product", build.productId);
    if (
      input.decision === "approve" &&
      (build.scanStatus !== "clean" || !build.scanner?.trim() || !build.scannedAt)
    ) {
      throw new AppError(
        "Only a provenance-backed clean malware scan can be approved",
        422,
        "BUILD_SCAN_NOT_CLEAN",
      );
    }

    const reviewed = await buildRepository.moderatePending(
      build.id,
      input.decision,
      {
        id: generateId("aud"),
        actorId: actor.id,
        actorType: actor.role === "admin" ? "admin" : "user",
        action: input.decision === "approve" ? "build.approved" : "build.rejected",
        targetId: build.id,
        targetType: "build",
        details: {
          productId: product.id,
          version: build.version,
          notes: input.notes,
          expectedRevision: input.expectedRevision,
        },
      },
      input.expectedRevision,
      currentToken,
      input.expectedPasswordHash,
    );
    if (!reviewed) {
      throw new AppError(
        "Build state changed before moderation completed",
        409,
        "BUILD_STATE_CHANGED",
      );
    }

    if (input.decision === "approve") {
      await publishCommittedEvent(() => ({
        id: generateId("evt"),
        type: "build.released",
        version: 1,
        timestamp: new Date().toISOString(),
        actor: { id: actor.id, type: "user" },
        aggregateId: reviewed.id,
        aggregateType: "build",
        payload: {
          buildId: reviewed.id,
          productId: reviewed.productId,
          version: reviewed.version,
          hash: reviewed.sha256Hash,
        },
      }));
    }

    return reviewed;
  }

  async quarantineBuild(
    input: {
      buildId: string;
      reason: string;
      notifyAffectedDownloaders?: boolean;
      /** AUD-36: hash proven at HTTP; rechecked inside the quarantine transaction. */
      expectedPasswordHash?: string;
    },
    actor: User,
    currentToken: string,
  ): Promise<Build> {
    if (!can(actor, "admin.moderation")) {
      throw new ForbiddenError("Moderator privilege is required to quarantine builds");
    }
    if (!input.expectedPasswordHash) {
      throw new AppError("Current password is required", 401, "FRESH_AUTH_REQUIRED");
    }

    const build = await buildRepository.findById(input.buildId);
    if (!build) throw new NotFoundError("Build", input.buildId);
    if (build.status !== "published") {
      throw new AppError(
        "Only a published build can enter quarantine",
        409,
        "BUILD_QUARANTINE_INVALID_STATE",
      );
    }

    const notifyAffectedDownloaders = input.notifyAffectedDownloaders === true;
    const quarantined = await buildRepository.quarantinePublishedAndRefreshProduct(
      build.id,
      actor.id,
      input.reason,
      {
        id: generateId("aud"),
        actorId: actor.id,
        actorType: actor.role === "admin" ? "admin" : "user",
        action: "build.quarantined",
        targetId: build.id,
        targetType: "build",
        details: {
          productId: build.productId,
          version: build.version,
          reason: input.reason,
          previousStatus: build.status,
          notifyAffectedDownloaders,
        },
      },
      currentToken,
      { notifyAffectedDownloaders },
      input.expectedPasswordHash,
    );
    if (!quarantined) {
      throw new AppError(
        "Build state changed before quarantine completed",
        409,
        "BUILD_STATE_CHANGED",
      );
    }
    return quarantined;
  }

  async restoreQuarantinedBuild(
    input: {
      buildId: string;
      reason: string;
      /** AUD-36: hash proven at HTTP; rechecked inside the restore transaction. */
      expectedPasswordHash?: string;
    },
    actor: User,
    currentToken: string,
  ): Promise<Build> {
    if (!can(actor, "admin.moderation")) {
      throw new ForbiddenError("Moderator privilege is required to restore quarantined builds");
    }
    if (!input.expectedPasswordHash) {
      throw new AppError("Current password is required", 401, "FRESH_AUTH_REQUIRED");
    }

    const build = await buildRepository.findById(input.buildId);
    if (!build) throw new NotFoundError("Build", input.buildId);
    if (build.status !== "quarantined") {
      throw new AppError(
        "Only a quarantined build can be restored",
        409,
        "BUILD_QUARANTINE_INVALID_STATE",
      );
    }
    if (
      build.quarantinePreviousStatus !== "published" ||
      build.scanStatus !== "clean" ||
      !build.scanner?.trim() ||
      !build.scannedAt
    ) {
      throw new AppError(
        "Quarantined build is not eligible for safe publication restore",
        422,
        "BUILD_QUARANTINE_RESTORE_UNSAFE",
      );
    }

    const restored = await buildRepository.restoreQuarantinedAndRefreshProduct(
      build.id,
      {
        id: generateId("aud"),
        actorId: actor.id,
        actorType: actor.role === "admin" ? "admin" : "user",
        action: "build.quarantine_restored",
        targetId: build.id,
        targetType: "build",
        details: {
          productId: build.productId,
          version: build.version,
          reason: input.reason,
          quarantineReason: build.quarantineReason,
        },
      },
      currentToken,
      input.expectedPasswordHash,
    );
    if (!restored) {
      throw new AppError(
        "Build state or safety evidence changed before restore completed",
        409,
        "BUILD_STATE_CHANGED",
      );
    }
    return restored;
  }

  async retireBuild(
    input: { productId: string; buildId: string; reason?: string },
    actor: User,
  ): Promise<Build> {
    const product = await productRepository.findById(input.productId);
    if (!product) throw new NotFoundError("Product", input.productId);
    if (!(await this.canManageProduct(product, actor, "build.retire"))) {
      throw new ForbiddenError("Not authorized to retire builds for this product");
    }

    const build = await buildRepository.findById(input.buildId);
    if (!build || build.productId !== product.id) {
      throw new NotFoundError("Build", input.buildId);
    }
    if (build.status === "retired") {
      throw new AppError("This build is already retired", 409, "BUILD_ALREADY_RETIRED");
    }

    const retired = await buildRepository.retireAndRefreshProduct(build.id, build.status, {
      id: generateId("aud"),
      actorId: actor.id,
      actorType: actor.role === "admin" ? "admin" : "user",
      action: "build.retired",
      targetId: build.id,
      targetType: "build",
      details: { productId: product.id, version: build.version, reason: input.reason },
    });
    if (!retired) {
      throw new AppError("Build state changed before retirement", 409, "BUILD_STATE_CHANGED");
    }

    return retired;
  }

  updateWithAudit(...args: Parameters<typeof productRepository.updateWithAudit>) {
    return productRepository.updateWithAudit(...args);
  }

  findBuildById(id: string) {
    return buildRepository.findById(id);
  }

  findPublishedBuildByProductAndId(productId: string, buildId: string) {
    return buildRepository.findPublishedByProductAndId(productId, buildId);
  }

  findLatestPublishedBuildByProduct(productId: string) {
    return buildRepository.findLatestPublishedByProduct(productId);
  }

  authorizeReviewDownload(...args: Parameters<typeof buildReviewDownloadRepository.authorize>) {
    return buildReviewDownloadRepository.authorize(...args);
  }

  authorizeResourceDownload(
    ...args: Parameters<typeof resourceDownloadAuthorizationRepository.authorize>
  ) {
    return resourceDownloadAuthorizationRepository.authorize(...args);
  }
}

export const productService = new ProductService();

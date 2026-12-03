import { createHash } from "node:crypto";
import {
  buildRepository,
  type EligibleStaleUnpaidOrder,
  ledgerRepository,
  orderOperationsRepository,
  orderRepository,
  organizationRepository,
  productRepository,
  promoCodeRepository,
  type StaleUnpaidOrderExpiry,
  sellerAccountForProduct,
  userRepository,
  type WalletOrderRefundResult,
  type WalletOrderSettlementResult,
  type WalletPurchasedBuild,
  walletFxRateRepository,
  walletOrderSettlementRepository,
  walletSellerHoldRepository,
  walletTopupRepository,
  walletWithdrawalRepository,
} from "@nexus/db";
import {
  AppError,
  assertFxCurrencies,
  assertProductionStubCreditRejected,
  assertSellerAccountId,
  buildStaffBalanceGrantPosting,
  buildVerifiedTopUpCreditPosting,
  buildVerifiedWithdrawalPayoutPosting,
  buildVerifiedWithdrawalRefundPosting,
  buildWalletSpendPosting,
  buildWithdrawalCancelPosting,
  buildWithdrawalHoldPosting,
  canManageOrganization,
  createTopUpIntent,
  createWithdrawalIntent,
  defaultWalletPaymentProviders,
  type ExplicitFxRate,
  ForbiddenError,
  markTopUpAwaitingProvider,
  markTopUpFailed,
  markWithdrawalAwaitingProvider,
  normalizePromoCode,
  ORDER_TERMS_LINE_LIMIT,
  type Order,
  type PaymentProviderId,
  type PaymentProviderPort,
  type PromoCodeRecord,
  type PromoQuote,
  paymentProviderCapabilityMatrix,
  quoteExplicitFx,
  quotePromoDiscount,
  selectPaymentProvider,
  type TopUpIntent,
  type User,
  type VerifiedProviderEvent,
  WALLET_INTENT_STALE_AFTER_MS,
  type WalletCurrency,
  type WalletSellerHold,
  type WithdrawalIntent,
  walletAccountIdForOrganization,
  walletAccountIdForUser,
} from "@nexus/domain";
import { generateId } from "@nexus/security";

/**
 * Wallet + multi-provider payment engine.
 *
 * Live PSP adapters are not wired. The stub provider is the only default port.
 * HTTP routes under `/api/wallet/*`, pay-with-wallet, and checkout/wallet stay dark
 * unless NEXUS_WALLET_ENGINE=1. Browser redirects never credit the wallet — only
 * verified provider events do. Wallet spend settles pending paid orders atomically.
 */
export function isWalletEngineEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.NEXUS_WALLET_ENGINE === "1";
}

/** Withdrawals require the engine and an explicit withdraw policy flag. */
export function isWalletWithdrawEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return isWalletEngineEnabled(env) && env.NEXUS_WALLET_WITHDRAW === "1";
}

export class WalletPaymentService {
  constructor(
    private readonly providers: readonly PaymentProviderPort[] = defaultWalletPaymentProviders(),
    private readonly topups = walletTopupRepository,
    private readonly withdrawals = walletWithdrawalRepository,
    private readonly ledger = ledgerRepository,
    private readonly settlements = walletOrderSettlementRepository,
    private readonly orders = orderRepository,
    private readonly products = productRepository,
    private readonly holds = walletSellerHoldRepository,
    private readonly orderOperations = orderOperationsRepository,
    private readonly builds = buildRepository,
    private readonly promos = promoCodeRepository,
    private readonly fxRates = walletFxRateRepository,
  ) {}

  /**
   * Admin/ops matrix. Live PSP credentials are never marked configured here —
   * stub is a local/CI adapter, not a live provider.
   */
  capabilityMatrix(liveConfigured: Readonly<Partial<Record<PaymentProviderId, boolean>>> = {}) {
    return paymentProviderCapabilityMatrix(this.providers, liveConfigured);
  }

  async startTopUp(input: {
    accountId: string;
    amount: number;
    currency: WalletCurrency;
    providerId: PaymentProviderId;
    idempotencyKey: string;
    returnPath: string;
    nowIso?: string;
  }): Promise<{ intent: TopUpIntent; redirectUrl: string | null }> {
    const existing = await this.topups.findByIdempotencyKey(input.idempotencyKey);
    if (existing) {
      if (
        existing.accountId !== input.accountId ||
        existing.amount !== input.amount ||
        existing.currency !== input.currency ||
        existing.providerId !== input.providerId
      ) {
        throw new AppError(
          "Top-up idempotency key already used",
          409,
          "TOPUP_IDEMPOTENCY_CONFLICT",
        );
      }
      return { intent: existing, redirectUrl: null };
    }

    const provider = selectPaymentProvider(this.providers, input.providerId, "topup");
    const intent = createTopUpIntent({
      id: generateId("pay"),
      accountId: input.accountId,
      amount: input.amount,
      currency: input.currency,
      providerId: input.providerId,
      idempotencyKey: input.idempotencyKey,
      nowIso: input.nowIso ?? new Date().toISOString(),
    });
    const session = await provider.createTopUpSession({
      intentId: intent.id,
      accountId: intent.accountId,
      amount: intent.amount,
      currency: intent.currency,
      idempotencyKey: intent.idempotencyKey,
      returnPath: input.returnPath,
    });
    const awaiting = markTopUpAwaitingProvider(intent, session.providerSessionId);
    const stored = await this.topups.insertAwaiting({
      intent: awaiting,
      returnPath: input.returnPath,
    });
    return {
      intent: stored,
      redirectUrl: session.redirectUrl,
    };
  }

  async startWithdrawal(input: {
    accountId: string;
    amount: number;
    currency: WalletCurrency;
    providerId: PaymentProviderId;
    idempotencyKey: string;
    nowIso?: string;
    expectedPasswordHash?: string;
  }): Promise<{ intent: WithdrawalIntent }> {
    if (!isWalletWithdrawEnabled()) {
      throw new AppError("Wallet withdrawals are disabled", 404, "WALLET_WITHDRAW_DISABLED");
    }
    const existing = await this.withdrawals.findByIdempotencyKey(input.idempotencyKey);
    if (existing) {
      if (
        existing.accountId !== input.accountId ||
        existing.amount !== input.amount ||
        existing.currency !== input.currency ||
        existing.providerId !== input.providerId
      ) {
        throw new AppError(
          "Withdrawal idempotency key already used",
          409,
          "WITHDRAWAL_IDEMPOTENCY_CONFLICT",
        );
      }
      return { intent: existing };
    }

    const provider = selectPaymentProvider(this.providers, input.providerId, "payout");
    const intent = createWithdrawalIntent({
      id: generateId("wwd"),
      accountId: input.accountId,
      amount: input.amount,
      currency: input.currency,
      providerId: input.providerId,
      idempotencyKey: input.idempotencyKey,
      nowIso: input.nowIso ?? new Date().toISOString(),
    });
    const session = await provider.createPayoutSession({
      intentId: intent.id,
      accountId: intent.accountId,
      amount: intent.amount,
      currency: intent.currency,
      idempotencyKey: intent.idempotencyKey,
    });
    const awaiting = markWithdrawalAwaitingProvider(intent, session.providerSessionId);
    const available = await this.ledger.getAccountBalance(awaiting.accountId, awaiting.currency);
    const holdEntries = buildWithdrawalHoldPosting({
      intent: awaiting,
      availableBalance: available,
      userEntryId: generateId("ldg"),
      escrowEntryId: generateId("ldg"),
    });
    const stored = await this.withdrawals.insertHoldAwaiting({
      intent: awaiting,
      holdLedgerBatchId: `wwd_hold_${awaiting.id}`,
      holdEntries,
      expectedPasswordHash: input.expectedPasswordHash,
    });
    return { intent: stored };
  }

  async listRecentWithdrawals(accountId: string, limit = 20): Promise<WithdrawalIntent[]> {
    return this.withdrawals.listRecentByAccount(accountId, limit);
  }

  /** Cancel an awaiting/created top-up before a verified provider credit. No ledger posting. */
  async cancelTopUp(input: {
    intentId: string;
    accountId: string;
  }): Promise<{ intent: TopUpIntent }> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    const stored = await this.topups.findById(input.intentId);
    if (!stored) {
      throw new AppError("Top-up intent not found", 404, "TOPUP_NOT_FOUND");
    }
    if (stored.accountId !== input.accountId) {
      throw new ForbiddenError("Not authorized for this top-up");
    }
    if (stored.status === "cancelled") {
      return { intent: stored };
    }
    const intent = await this.topups.cancelAwaiting({
      intentId: stored.id,
      accountId: input.accountId,
    });
    return { intent };
  }

  async cancelWithdrawal(input: {
    intentId: string;
    accountId: string;
    expectedPasswordHash?: string;
  }): Promise<{ intent: WithdrawalIntent }> {
    if (!isWalletWithdrawEnabled()) {
      throw new AppError("Wallet withdrawals are disabled", 404, "WALLET_WITHDRAW_DISABLED");
    }
    const stored = await this.withdrawals.findById(input.intentId);
    if (!stored) {
      throw new AppError("Withdrawal intent not found", 404, "WITHDRAWAL_NOT_FOUND");
    }
    if (stored.accountId !== input.accountId) {
      throw new ForbiddenError("Not authorized for this withdrawal");
    }
    if (stored.status === "cancelled") {
      return { intent: stored };
    }
    const entries = buildWithdrawalCancelPosting({
      intent: stored,
      escrowEntryId: generateId("ldg"),
      userEntryId: generateId("ldg"),
    });
    const result = await this.withdrawals.cancelAwaiting({
      intentId: stored.id,
      accountId: input.accountId,
      settleLedgerBatchId: `wwd_cancel_${stored.id}`,
      entries,
      expectedPasswordHash: input.expectedPasswordHash,
    });
    return { intent: result.intent };
  }

  /**
   * Apply a stub-only verified payout outcome for an awaiting withdrawal.
   * Live payout adapters stay off — this closes the escrow loop in development/CI.
   */
  async settleStubWithdrawal(input: {
    intentId: string;
    accountId: string;
    outcome: "succeeded" | "failed";
    expectedPasswordHash?: string;
  }): Promise<{
    intent: WithdrawalIntent;
    kind: Extract<VerifiedProviderEvent["kind"], "payout_succeeded" | "payout_failed">;
    settled: boolean;
  }> {
    if (!isWalletWithdrawEnabled()) {
      throw new AppError("Wallet withdrawals are disabled", 404, "WALLET_WITHDRAW_DISABLED");
    }
    const stored = await this.withdrawals.findById(input.intentId);
    if (!stored) {
      throw new AppError("Withdrawal intent not found", 404, "WITHDRAWAL_NOT_FOUND");
    }
    if (stored.accountId !== input.accountId) {
      throw new ForbiddenError("Not authorized for this withdrawal");
    }
    if (stored.providerId !== "stub") {
      throw new AppError(
        "Stub payout settle is only available for the stub provider",
        400,
        "WALLET_STUB_SETTLE_PROVIDER",
      );
    }
    const kind = input.outcome === "succeeded" ? "payout_succeeded" : "payout_failed";
    const event: VerifiedProviderEvent = {
      providerId: "stub",
      providerEventId: `stub_payout_${kind}_${stored.id}`,
      kind,
      intentId: stored.id,
      amount: stored.amount,
      currency: stored.currency,
    };
    const result = await this.applyVerifiedPayoutEvent(event, stored.id);
    return {
      intent: result.intent,
      kind: result.kind as "payout_succeeded" | "payout_failed",
      settled: result.entries !== null,
    };
  }

  /**
   * Apply a stub-only verified top-up outcome for an awaiting intent.
   * Goes through the same webhook verification path; live PSP adapters stay off.
   */
  async creditStubTopUp(input: {
    intentId: string;
    accountId: string;
    outcome: "succeeded" | "failed";
  }): Promise<{
    intent: TopUpIntent;
    kind: Extract<VerifiedProviderEvent["kind"], "topup_succeeded" | "topup_failed">;
    credited: boolean;
  }> {
    // AUD-43: fail closed before any read or mutation, so in production the intent is
    // never marked succeeded and no ledger credit is posted.
    assertProductionStubCreditRejected();
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    const stored = await this.topups.findById(input.intentId);
    if (!stored) {
      throw new AppError("Top-up intent not found", 404, "TOPUP_NOT_FOUND");
    }
    if (stored.accountId !== input.accountId) {
      throw new ForbiddenError("Not authorized for this top-up");
    }
    if (stored.providerId !== "stub") {
      throw new AppError(
        "Stub top-up credit is only available for the stub provider",
        400,
        "WALLET_STUB_CREDIT_PROVIDER",
      );
    }
    const kind = input.outcome === "succeeded" ? "topup_succeeded" : "topup_failed";
    const providerEventId = `stub_topup_${kind}_${stored.id}`;
    const rawBody = JSON.stringify({
      kind,
      intentId: stored.id,
      amount: stored.amount,
      currency: stored.currency,
      providerEventId,
    });
    const result = await this.applyVerifiedWebhook("stub", rawBody, {
      "x-nexus-stub-signature": "stub-ok",
    });
    return {
      intent: result.intent as TopUpIntent,
      kind: result.kind as "topup_succeeded" | "topup_failed",
      credited: result.kind === "topup_succeeded" && result.entries !== null,
    };
  }

  async applyVerifiedWebhook(
    providerId: PaymentProviderId,
    rawBody: string,
    headers: Readonly<Record<string, string>>,
    intentId?: string,
  ): Promise<{
    intent: TopUpIntent | WithdrawalIntent;
    entries: ReturnType<typeof buildVerifiedTopUpCreditPosting>["entries"] | null;
    kind: VerifiedProviderEvent["kind"];
  }> {
    const provider = selectPaymentProvider(this.providers, providerId, "webhook_verify");
    const event: VerifiedProviderEvent = await provider.verifyWebhook({ rawBody, headers });
    const targetId = intentId ?? event.intentId;

    if (event.kind === "payout_succeeded" || event.kind === "payout_failed") {
      return this.applyVerifiedPayoutEvent(event, targetId);
    }

    const stored = await this.topups.findById(targetId);
    if (!stored) {
      throw new AppError("Top-up intent not found", 404, "TOPUP_NOT_FOUND");
    }

    if (event.kind === "topup_failed") {
      const failedDomain = markTopUpFailed(stored, event);
      const failed = await this.topups.markFailed(failedDomain.id, event.providerEventId);
      return { intent: failed, entries: null, kind: event.kind };
    }

    if (stored.status === "succeeded") {
      return { intent: stored, entries: null, kind: event.kind };
    }

    const credited = buildVerifiedTopUpCreditPosting({
      intent: stored,
      event,
      userEntryId: generateId("ldg"),
      clearingEntryId: generateId("ldg"),
    });
    const batchId = `topup_${stored.id}`;
    if (
      "creditVerified" in this.topups &&
      typeof (this.topups as { creditVerified?: unknown }).creditVerified === "function"
    ) {
      const result = await (
        this.topups as {
          creditVerified: (input: {
            intentId: string;
            providerEventId: string;
            ledgerBatchId: string;
            entries: typeof credited.entries;
          }) => Promise<{ intent: TopUpIntent; entries: typeof credited.entries | null }>;
        }
      ).creditVerified({
        intentId: stored.id,
        providerEventId: event.providerEventId,
        ledgerBatchId: batchId,
        entries: credited.entries,
      });
      return {
        intent: result.intent,
        entries: result.entries,
        kind: event.kind,
      };
    }
    await this.ledger.post(batchId, credited.entries);
    const intent = await this.topups.markSucceeded({
      intentId: stored.id,
      providerEventId: event.providerEventId,
      ledgerBatchId: batchId,
    });
    return { intent, entries: credited.entries, kind: event.kind };
  }

  private async applyVerifiedPayoutEvent(
    event: VerifiedProviderEvent,
    targetId: string,
  ): Promise<{
    intent: WithdrawalIntent;
    entries: ReturnType<typeof buildVerifiedWithdrawalPayoutPosting> | null;
    kind: VerifiedProviderEvent["kind"];
  }> {
    const stored = await this.withdrawals.findById(targetId);
    if (!stored) {
      throw new AppError("Withdrawal intent not found", 404, "WITHDRAWAL_NOT_FOUND");
    }
    if (event.kind === "payout_failed") {
      // A failed withdrawal intent is terminal: the money already left escrow.
      // The domain posting builder rejects a non-awaiting intent, so a
      // redelivered failure must be answered here instead of posting again.
      if (stored.status === "failed") {
        return { intent: stored, entries: null, kind: event.kind };
      }
      const entries = buildVerifiedWithdrawalRefundPosting({
        intent: stored,
        event,
        escrowEntryId: generateId("ldg"),
        userEntryId: generateId("ldg"),
      });
      const result = await this.withdrawals.failVerified({
        intentId: stored.id,
        providerEventId: event.providerEventId,
        settleLedgerBatchId: `wwd_fail_${stored.id}`,
        entries,
      });
      return { intent: result.intent, entries: result.entries, kind: event.kind };
    }
    if (stored.status === "succeeded") {
      return { intent: stored, entries: null, kind: event.kind };
    }
    const entries = buildVerifiedWithdrawalPayoutPosting({
      intent: stored,
      event,
      escrowEntryId: generateId("ldg"),
      clearingEntryId: generateId("ldg"),
    });
    const result = await this.withdrawals.settleVerified({
      intentId: stored.id,
      providerEventId: event.providerEventId,
      settleLedgerBatchId: `wwd_pay_${stored.id}`,
      entries,
    });
    return { intent: result.intent, entries: result.entries, kind: event.kind };
  }

  spendFromWallet(input: {
    accountId: string;
    amount: number;
    currency: WalletCurrency;
    orderId: string;
    availableBalance: number;
    platformFee: number;
    sellerHolds: ReadonlyArray<{
      sellerAccountId: string;
      escrowAccountId: string;
      amount: number;
    }>;
  }) {
    return buildWalletSpendPosting({
      accountId: input.accountId,
      amount: input.amount,
      currency: input.currency,
      orderId: input.orderId,
      availableBalance: input.availableBalance,
      userEntryId: generateId("ldg"),
      platformFeeEntryId: generateId("ldg"),
      platformFee: input.platformFee,
      sellerHolds: input.sellerHolds.map((hold) => ({
        ...hold,
        entryId: generateId("ldg"),
      })),
    });
  }

  async settleOrderFromWallet(input: {
    user: User;
    currentToken: string;
    orderId: string;
    purchasedBuilds?: readonly WalletPurchasedBuild[];
  }) {
    return this.settlements.settle({
      buyerId: input.user.id,
      currentToken: input.currentToken,
      orderId: input.orderId,
      purchasedBuilds: input.purchasedBuilds,
    });
  }

  /**
   * Staff-executed full wallet order refund. Dark unless NEXUS_WALLET_ENGINE=1.
   * Live PSP refund adapters stay off — this only reverses the site-wallet ledger.
   */
  async refundWalletOrder(input: {
    actor: User;
    orderId: string;
  }): Promise<WalletOrderRefundResult> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    if (input.actor.role !== "admin") {
      throw new ForbiddenError();
    }
    return this.settlements.refund({
      actorId: input.actor.id,
      orderId: input.orderId,
    });
  }

  async createPendingPaidOrder(input: {
    user: User;
    order: Omit<Order, "createdAt" | "updatedAt">;
  }): Promise<Order> {
    if (input.order.buyerId !== input.user.id) {
      throw new AppError("Buyer mismatch", 403, "FORBIDDEN");
    }
    if (input.order.totalAmount <= 0) {
      throw new AppError("Paid order requires a positive total", 400, "ORDER_NOT_PAYABLE");
    }
    return this.orders.create(input.order);
  }

  /**
   * Create a pending paid order from published paid catalog lines and settle it
   * from the buyer's site wallet. Card `/api/checkout` stays disabled.
   */
  async checkoutAndSettleFromWallet(input: {
    user: User;
    currentToken: string;
    productIds: string[];
    buildId?: string;
    promoCode?: string;
  }): Promise<
    WalletOrderSettlementResult & {
      orderNumber: string;
      listAmount: number;
      discountAmount: number;
      promoCode: string | null;
    }
  > {
    const uniqueIds = [...new Set(input.productIds)];
    if (
      uniqueIds.length === 0 ||
      uniqueIds.length > ORDER_TERMS_LINE_LIMIT ||
      uniqueIds.length !== input.productIds.length
    ) {
      throw new AppError("Invalid wallet checkout", 400, "WALLET_CHECKOUT_INVALID");
    }
    if (input.buildId && uniqueIds.length !== 1) {
      throw new AppError("Invalid wallet checkout", 400, "WALLET_CHECKOUT_INVALID");
    }

    const catalog = await this.products.listPublishedPaidByIds(uniqueIds);
    if (catalog.length !== uniqueIds.length) {
      throw new AppError("Catalog terms changed", 409, "ORDER_CATALOG_CHANGED");
    }
    const byId = new Map(catalog.map((product) => [product.id, product]));
    const ordered = uniqueIds.map((id) => {
      const product = byId.get(id);
      if (!product) throw new AppError("Catalog terms changed", 409, "ORDER_CATALOG_CHANGED");
      return product;
    });

    // Identity precondition: nobody may buy their own listing. This applies the
    // same seller-account rule as settlement and runs before the pending order
    // is built, so a rejected checkout leaves no order row behind.
    const buyerAccountId = walletAccountIdForUser(input.user.id);
    for (const product of ordered) {
      if (sellerAccountForProduct(product) === buyerAccountId) {
        throw new AppError("Buyer cannot purchase own listing", 409, "WALLET_SPEND_INVALID");
      }
    }

    const first = ordered[0];
    if (!first) throw new AppError("Catalog terms changed", 409, "ORDER_CATALOG_CHANGED");
    const currency = first.currency as WalletCurrency;
    if (!["USD", "EUR", "RUB"].includes(currency)) {
      throw new AppError("Order currency is not supported", 400, "WALLET_CURRENCY_INVALID");
    }
    if (ordered.some((product) => product.currency !== currency)) {
      throw new AppError("Mixed currencies are not supported", 400, "WALLET_CHECKOUT_INVALID");
    }

    let total = 0n;
    for (const product of ordered) {
      if (!Number.isSafeInteger(product.price) || product.price <= 0) {
        throw new AppError("Catalog terms changed", 409, "ORDER_CATALOG_CHANGED");
      }
      total += BigInt(product.price);
    }
    if (total <= 0n || total > 100_000_000n) {
      throw new AppError("Order total is out of range", 400, "ORDER_NOT_PAYABLE");
    }
    const listAmount = Number(total);
    let chargedAmount = listAmount;
    let discountAmount = 0;
    let appliedCode: string | null = null;
    if (input.promoCode) {
      const quote = await this.quotePromoForList({
        buyerId: input.user.id,
        code: input.promoCode,
        listAmount,
        currency,
      });
      chargedAmount = quote.chargedAmount;
      discountAmount = quote.discountAmount;
      appliedCode = quote.code;
    }

    const purchasedBuilds: WalletPurchasedBuild[] = [];
    if (input.buildId) {
      const build = await this.builds.findPublishedByProductAndId(first.id, input.buildId);
      if (!build) {
        throw new AppError("Published build is unavailable", 409, "ORDER_CATALOG_CHANGED");
      }
      purchasedBuilds.push({
        productId: first.id,
        buildId: build.id,
        version: build.version,
      });
    }

    const orderId = generateId("ord");
    const orderNumber = `NEXUS-${orderId.slice(4, 12).toUpperCase()}`;
    const order: Omit<Order, "createdAt" | "updatedAt"> = {
      id: orderId,
      orderNumber,
      buyerId: input.user.id,
      status: "pending",
      totalAmount: chargedAmount,
      currency,
      listAmount: appliedCode ? listAmount : null,
      discountAmount: appliedCode ? discountAmount : null,
      promoCode: appliedCode,
      items: ordered.map((product) => ({
        id: generateId("ite"),
        orderId,
        productId: product.id,
        unitPrice: product.price,
        currency,
      })),
    };

    await this.createPendingPaidOrder({ user: input.user, order });
    const settled = await this.settleOrderFromWallet({
      user: input.user,
      currentToken: input.currentToken,
      orderId,
      purchasedBuilds,
    });
    return {
      ...settled,
      orderNumber,
      listAmount,
      discountAmount,
      promoCode: appliedCode,
    };
  }

  /**
   * Preview a platform promo against the current published paid catalog.
   * Does not reserve the code. Settlement rechecks and redeems it.
   */
  async quoteWalletPromo(input: {
    user: User;
    productIds: string[];
    buildId?: string;
    promoCode: string;
  }): Promise<PromoQuote> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    const priced = await this.checkoutAndSettleCatalog(input);
    return this.quotePromoForList({
      buyerId: input.user.id,
      code: input.promoCode,
      listAmount: priced.listAmount,
      currency: priced.currency,
    });
  }

  async listFxRates(): Promise<ExplicitFxRate[]> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    return this.fxRates.list();
  }

  async setFxRate(input: {
    actor: User;
    baseCurrency: string;
    quoteCurrency: string;
    baseAmount: number;
    quoteAmount: number;
  }): Promise<ExplicitFxRate> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    if (input.actor.role !== "admin") throw new ForbiddenError();
    assertFxCurrencies(input.baseCurrency, input.quoteCurrency);
    quoteExplicitFx({
      sourceAmount: input.baseAmount,
      baseAmount: input.baseAmount,
      quoteAmount: input.quoteAmount,
    });
    return this.fxRates.save({
      actorId: input.actor.id,
      baseCurrency: input.baseCurrency as WalletCurrency,
      quoteCurrency: input.quoteCurrency as WalletCurrency,
      baseAmount: input.baseAmount,
      quoteAmount: input.quoteAmount,
    });
  }

  async createPromoCode(input: {
    actor: User;
    code: string;
    kind: "percent" | "fixed";
    percent?: number;
    amount?: number;
    currency?: WalletCurrency;
    maxRedemptions?: number;
  }): Promise<PromoCodeRecord> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    if (input.actor.role !== "admin") throw new ForbiddenError();
    const code = normalizePromoCode(input.code);
    if (input.kind === "percent") {
      if (
        !Number.isSafeInteger(input.percent) ||
        (input.percent ?? 0) < 1 ||
        (input.percent ?? 0) > 90 ||
        input.amount !== undefined ||
        input.currency
      ) {
        throw new AppError("Promo code is invalid", 400, "PROMO_INVALID");
      }
    } else if (
      !Number.isSafeInteger(input.amount) ||
      (input.amount ?? 0) < 1 ||
      !input.currency ||
      input.percent !== undefined
    ) {
      throw new AppError("Promo code is invalid", 400, "PROMO_INVALID");
    }
    return this.promos.create({
      actorId: input.actor.id,
      code,
      kind: input.kind,
      percent: input.kind === "percent" ? (input.percent ?? null) : null,
      amount: input.kind === "fixed" ? (input.amount ?? null) : null,
      currency: input.kind === "fixed" ? (input.currency ?? null) : null,
      maxRedemptions: input.maxRedemptions ?? null,
    });
  }

  private async quotePromoForList(input: {
    buyerId: string;
    code: string;
    listAmount: number;
    currency: WalletCurrency;
  }): Promise<PromoQuote> {
    const code = normalizePromoCode(input.code);
    const promo = await this.promos.findByCode(code);
    if (!promo) throw new AppError("Promo code was not found", 404, "PROMO_NOT_FOUND");
    if (await this.promos.buyerHasRedeemed(input.buyerId, code)) {
      throw new AppError("Promo code was already used", 409, "PROMO_ALREADY_USED");
    }
    return quotePromoDiscount({
      listAmount: input.listAmount,
      currency: input.currency,
      promo,
      now: new Date(),
    });
  }

  private async checkoutAndSettleCatalog(input: {
    productIds: string[];
    buildId?: string;
  }): Promise<{ listAmount: number; currency: WalletCurrency }> {
    const uniqueIds = [...new Set(input.productIds)];
    if (
      uniqueIds.length === 0 ||
      uniqueIds.length > ORDER_TERMS_LINE_LIMIT ||
      uniqueIds.length !== input.productIds.length
    ) {
      throw new AppError("Invalid wallet checkout", 400, "WALLET_CHECKOUT_INVALID");
    }
    if (input.buildId && uniqueIds.length !== 1) {
      throw new AppError("Invalid wallet checkout", 400, "WALLET_CHECKOUT_INVALID");
    }
    const catalog = await this.products.listPublishedPaidByIds(uniqueIds);
    if (catalog.length !== uniqueIds.length) {
      throw new AppError("Catalog terms changed", 409, "ORDER_CATALOG_CHANGED");
    }
    const byId = new Map(catalog.map((product) => [product.id, product]));
    const ordered = uniqueIds.map((id) => {
      const product = byId.get(id);
      if (!product) throw new AppError("Catalog terms changed", 409, "ORDER_CATALOG_CHANGED");
      return product;
    });
    const first = ordered[0];
    if (!first) throw new AppError("Catalog terms changed", 409, "ORDER_CATALOG_CHANGED");
    const currency = first.currency as WalletCurrency;
    if (!["USD", "EUR", "RUB"].includes(currency)) {
      throw new AppError("Order currency is not supported", 400, "WALLET_CURRENCY_INVALID");
    }
    if (ordered.some((product) => product.currency !== currency)) {
      throw new AppError("Mixed currencies are not supported", 400, "WALLET_CHECKOUT_INVALID");
    }
    let total = 0n;
    for (const product of ordered) {
      if (!Number.isSafeInteger(product.price) || product.price <= 0) {
        throw new AppError("Catalog terms changed", 409, "ORDER_CATALOG_CHANGED");
      }
      total += BigInt(product.price);
    }
    if (total <= 1n || total > 100_000_000n) {
      throw new AppError("Order total is out of range", 400, "ORDER_NOT_PAYABLE");
    }
    if (input.buildId) {
      const build = await this.builds.findPublishedByProductAndId(first.id, input.buildId);
      if (!build)
        throw new AppError("Published build is unavailable", 409, "ORDER_CATALOG_CHANGED");
    }
    return { listAmount: Number(total), currency };
  }

  async getAvailableBalance(accountId: string, currency: WalletCurrency): Promise<number> {
    return this.ledger.getAccountBalance(accountId, currency);
  }

  /**
   * Admin credit of available site-wallet balance. Balanced staff_grant posting
   * plus an audit row. Dark unless the wallet engine is on. Not a PSP top-up.
   */
  async grantStaffBalance(input: {
    actor: User;
    username: string;
    amount: number;
    currency: WalletCurrency;
    reason: string;
    idempotencyKey: string;
  }): Promise<{
    grantId: string;
    username: string;
    accountId: string;
    amount: number;
    currency: WalletCurrency;
    available: number;
    actorId: string;
  }> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    if (input.actor.role !== "admin") throw new ForbiddenError();
    const target = await userRepository.findByUsername(input.username);
    if (!target) {
      throw new AppError("Wallet grant user was not found", 404, "WALLET_GRANT_USER_NOT_FOUND");
    }
    const accountId = walletAccountIdForUser(target.id);
    const digest = createHash("sha256")
      .update(`staff-grant:${input.idempotencyKey}`)
      .digest("hex")
      .slice(0, 24);
    const grantId = `wgr_${digest}`;
    const entries = buildStaffBalanceGrantPosting({
      grantId,
      accountId,
      amount: input.amount,
      currency: input.currency,
      reason: input.reason,
      actorId: input.actor.id,
      userEntryId: `wgrc_${digest}`,
      clearingEntryId: `wgrd_${digest}`,
    });
    await this.ledger.postAudited(`wgrb_${digest}`, entries, {
      id: `wgra_${digest}`,
      actorId: input.actor.id,
      actorType: "admin",
      action: "wallet.staff_grant",
      targetId: target.id,
      targetType: "user",
      details: {
        grantId,
        username: target.username,
        accountId,
        amount: input.amount,
        currency: input.currency,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      },
    });
    const available = await this.getAvailableBalance(accountId, input.currency);
    return {
      grantId,
      username: target.username,
      accountId,
      amount: input.amount,
      currency: input.currency,
      available,
      actorId: input.actor.id,
    };
  }

  async listRecentTopUps(accountId: string, limit = 20): Promise<TopUpIntent[]> {
    return this.topups.listRecentByAccount(accountId, limit);
  }

  /** Audited ledger lines for the account (top-up credits and wallet spends). */
  async listRecentActivity(accountId: string, currency: WalletCurrency, limit = 20) {
    return this.ledger.listRecentByAccount(accountId, currency, limit);
  }

  /**
   * Resolve the seller ledger account the actor may inspect or release.
   * Personal account by default; organization account when the actor is owner/admin.
   */
  async resolveSellerAccountId(actor: User, organizationId?: string): Promise<string> {
    if (!organizationId) {
      const accountId = walletAccountIdForUser(actor.id);
      assertSellerAccountId(accountId);
      return accountId;
    }
    const membership = await organizationRepository.findServerMembershipForUser(
      organizationId,
      actor.id,
    );
    if (!membership || !canManageOrganization(membership.role)) {
      throw new ForbiddenError("Not authorized for organization seller holds");
    }
    const accountId = walletAccountIdForOrganization(organizationId);
    assertSellerAccountId(accountId);
    return accountId;
  }

  async listManageableOrganizationSellerAccounts(
    actor: User,
  ): Promise<Array<{ organizationId: string; accountId: string }>> {
    const memberships = await organizationRepository.listUserMemberships(actor.id);
    return memberships
      .filter((membership) => canManageOrganization(membership.role))
      .map((membership) => ({
        organizationId: membership.organizationId,
        accountId: walletAccountIdForOrganization(membership.organizationId),
      }));
  }

  async getHeldBalance(sellerAccountId: string, currency: WalletCurrency): Promise<number> {
    assertSellerAccountId(sellerAccountId);
    return this.holds.sumHeldBySeller(sellerAccountId, currency);
  }

  async listHeld(sellerAccountId: string, limit = 20): Promise<WalletSellerHold[]> {
    assertSellerAccountId(sellerAccountId);
    return this.holds.listHeldBySeller(sellerAccountId, limit);
  }

  /**
   * AUD-45: no caller-supplied clock. Maturity is decided by server time inside the
   * repository, so a seller cannot advance time to release holds that are not yet due.
   */
  async releaseMaturedHolds(sellerAccountId: string): Promise<WalletSellerHold[]> {
    assertSellerAccountId(sellerAccountId);
    return this.holds.releaseMaturedForSeller({ sellerAccountId });
  }

  /** Operator/admin batch: release matured holds across all seller accounts. */
  async releaseMaturedHoldsBatch(input: {
    nowIso?: string;
    limit?: number;
  }): Promise<WalletSellerHold[]> {
    return this.holds.releaseMaturedBatch(input);
  }

  /**
   * Admin read-only matured holds the next releaseMaturedHoldsBatch would process.
   * Does not mutate ledger or holds. Engine-gated.
   */
  async listAdminEligibleMaturedHolds(
    input: { nowIso?: string; limit?: number } = {},
  ): Promise<WalletSellerHold[]> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    return this.holds.listEligibleMatured(input);
  }

  /**
   * Admin read-only unpaid pending orders the next expireStalePendingOrders batch would process.
   * Does not mutate orders or ledger. Engine-gated. Default age WALLET_INTENT_STALE_AFTER_MS (7d).
   */
  async listAdminEligibleStaleUnpaidOrders(
    input: { nowIso?: string; maxAgeMs?: number; limit?: number } = {},
  ): Promise<EligibleStaleUnpaidOrder[]> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    const maxAgeMs = input.maxAgeMs ?? WALLET_INTENT_STALE_AFTER_MS;
    if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 60_000) {
      throw new AppError("Stale intent max age is invalid", 400, "WALLET_INTENT_STALE_INVALID");
    }
    const olderThanIso = new Date(Date.parse(nowIso) - maxAgeMs).toISOString();
    return this.orderOperations.listEligibleStaleUnpaid({
      olderThanIso,
      limit: input.limit,
    });
  }

  /**
   * Admin read-only stale top-ups the next expireStaleTopUps batch would process.
   * Does not mutate ledger or intents. Engine-gated. Default age WALLET_INTENT_STALE_AFTER_MS (7d).
   */
  async listAdminEligibleStaleTopUps(
    input: { nowIso?: string; maxAgeMs?: number; limit?: number } = {},
  ): Promise<TopUpIntent[]> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    const maxAgeMs = input.maxAgeMs ?? WALLET_INTENT_STALE_AFTER_MS;
    if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 60_000) {
      throw new AppError("Stale intent max age is invalid", 400, "WALLET_INTENT_STALE_INVALID");
    }
    const olderThanIso = new Date(Date.parse(nowIso) - maxAgeMs).toISOString();
    return this.topups.listEligibleStaleAwaiting({ olderThanIso, limit: input.limit });
  }

  /**
   * Admin read-only stale withdrawals the next expireStaleWithdrawals batch would process.
   * Requires engine + withdraw policy. Does not mutate ledger or intents.
   */
  async listAdminEligibleStaleWithdrawals(
    input: { nowIso?: string; maxAgeMs?: number; limit?: number } = {},
  ): Promise<WithdrawalIntent[]> {
    if (!isWalletWithdrawEnabled()) {
      throw new AppError("Wallet withdrawals are disabled", 404, "WALLET_WITHDRAW_DISABLED");
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    const maxAgeMs = input.maxAgeMs ?? WALLET_INTENT_STALE_AFTER_MS;
    if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 60_000) {
      throw new AppError("Stale intent max age is invalid", 400, "WALLET_INTENT_STALE_INVALID");
    }
    const olderThanIso = new Date(Date.parse(nowIso) - maxAgeMs).toISOString();
    return this.withdrawals.listEligibleStaleAwaiting({ olderThanIso, limit: input.limit });
  }

  /**
   * Admin read-only recent top-up intents across accounts.
   * Does not mutate ledger or intents. Engine-gated.
   */
  async listAdminRecentTopUps(limit = 20): Promise<TopUpIntent[]> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    return this.topups.listRecentAcrossAccounts(limit);
  }

  /**
   * Admin read-only recent withdrawal intents across accounts.
   * Requires engine + withdraw policy. Does not mutate ledger or intents.
   */
  async listAdminRecentWithdrawals(limit = 20): Promise<WithdrawalIntent[]> {
    if (!isWalletWithdrawEnabled()) {
      throw new AppError("Wallet withdrawals are disabled", 404, "WALLET_WITHDRAW_DISABLED");
    }
    return this.withdrawals.listRecentAcrossAccounts(limit);
  }

  /**
   * Read-only preview of how many rows the next admin batch CTAs would process
   * under the default age window and batch limit. Not a cron and not a PSP action.
   */
  async previewAdminBatchEligible(
    input: { nowIso?: string; maxAgeMs?: number; limit?: number } = {},
  ): Promise<{
    holds: number;
    topups: number;
    unpaidOrders: number;
    withdrawals: number | null;
  }> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    const maxAgeMs = input.maxAgeMs ?? WALLET_INTENT_STALE_AFTER_MS;
    if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 60_000) {
      throw new AppError("Stale intent max age is invalid", 400, "WALLET_INTENT_STALE_INVALID");
    }
    const olderThanIso = new Date(Date.parse(nowIso) - maxAgeMs).toISOString();
    const [holds, topups, unpaidOrders, withdrawals] = await Promise.all([
      this.holds.countEligibleMatured({ nowIso, limit: input.limit }),
      this.topups.countEligibleStaleAwaiting({ olderThanIso, limit: input.limit }),
      this.orderOperations.countEligibleStaleUnpaid({ olderThanIso, limit: input.limit }),
      isWalletWithdrawEnabled()
        ? this.withdrawals.countEligibleStaleAwaiting({ olderThanIso, limit: input.limit })
        : Promise.resolve(null),
    ]);
    return { holds, topups, unpaidOrders, withdrawals };
  }

  /**
   * Admin batch: mark stale awaiting/created top-ups failed (no ledger).
   * Default age is WALLET_INTENT_STALE_AFTER_MS (7d).
   */
  async expireStaleTopUps(
    input: { nowIso?: string; maxAgeMs?: number; limit?: number } = {},
  ): Promise<TopUpIntent[]> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    const maxAgeMs = input.maxAgeMs ?? WALLET_INTENT_STALE_AFTER_MS;
    if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 60_000) {
      throw new AppError("Stale intent max age is invalid", 400, "WALLET_INTENT_STALE_INVALID");
    }
    const olderThanIso = new Date(Date.parse(nowIso) - maxAgeMs).toISOString();
    return this.topups.expireStaleAwaiting({ olderThanIso, limit: input.limit });
  }

  /**
   * Admin batch: cancel stale awaiting withdrawals and return escrow to available.
   * Requires withdraw policy. Default age is WALLET_INTENT_STALE_AFTER_MS (7d).
   */
  async expireStaleWithdrawals(
    input: { nowIso?: string; maxAgeMs?: number; limit?: number } = {},
  ): Promise<WithdrawalIntent[]> {
    if (!isWalletWithdrawEnabled()) {
      throw new AppError("Wallet withdrawals are disabled", 404, "WALLET_WITHDRAW_DISABLED");
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    const maxAgeMs = input.maxAgeMs ?? WALLET_INTENT_STALE_AFTER_MS;
    if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 60_000) {
      throw new AppError("Stale intent max age is invalid", 400, "WALLET_INTENT_STALE_INVALID");
    }
    const olderThanIso = new Date(Date.parse(nowIso) - maxAgeMs).toISOString();
    return this.withdrawals.expireStaleAwaiting({ olderThanIso, limit: input.limit });
  }

  /**
   * Admin batch: cancel stale unpaid pending orders (no payments, no ledger).
   * Covers orphans from create-then-settle wallet checkout. Default age 7d.
   */
  async expireStalePendingOrders(input: {
    actorId: string;
    nowIso?: string;
    maxAgeMs?: number;
    limit?: number;
  }): Promise<StaleUnpaidOrderExpiry[]> {
    if (!isWalletEngineEnabled()) {
      throw new AppError("Wallet engine is disabled", 404, "WALLET_ENGINE_DISABLED");
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    const maxAgeMs = input.maxAgeMs ?? WALLET_INTENT_STALE_AFTER_MS;
    if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 60_000) {
      throw new AppError("Stale intent max age is invalid", 400, "WALLET_INTENT_STALE_INVALID");
    }
    const olderThanIso = new Date(Date.parse(nowIso) - maxAgeMs).toISOString();
    return this.orderOperations.expireStaleUnpaid({
      actorId: input.actorId,
      olderThanIso,
      limit: input.limit,
    });
  }
}

import { PAYMENT_PROVIDER_IDS, WALLET_CURRENCIES } from "@nexus/domain";
import { z } from "zod";

const providerId = z.enum(PAYMENT_PROVIDER_IDS);
const currency = z.enum(WALLET_CURRENCIES);
const idempotencyKey = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,128}$/u, "Idempotency key must be 8–128 URL-safe characters");
const RETURN_PATH_ORIGIN = "https://nexus.invalid";

// The URL parser strips tabs, newlines and other C0 controls instead of
// encoding them, so a value like "/\t/evil.example" would resolve to the
// foreign origin "https://evil.example". Reject them before parsing.
function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

// The URL parser drops tabs, carriage returns and newlines while resolving a
// relative path, so "/\t/evil.example" would otherwise normalize into the
// protocol-relative "//evil.example". Control characters are rejected outright
// and the resolved origin is compared against the fixed local origin, which
// also catches dot-segment collapses such as "/..//evil.example".
function isSameOriginReturnPath(value: string): boolean {
  if (!value.startsWith("/") || value.includes("\\")) return false;
  if (hasControlCharacter(value)) return false;
  try {
    const url = new URL(value, RETURN_PATH_ORIGIN);
    return url.origin === RETURN_PATH_ORIGIN && !url.pathname.startsWith("//");
  } catch {
    return false;
  }
}

const returnPath = z
  .string()
  .min(1)
  .max(512)
  .refine(isSameOriginReturnPath, "Return path must be a same-origin absolute path");

const organizationId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{3,128}$/u, "Organization id must be 3–128 URL-safe characters");

export const walletTopUpCreateSchema = z
  .object({
    amount: z.number().int().positive().max(2_147_483_647),
    currency,
    providerId,
    idempotencyKey,
    returnPath,
    organizationId: organizationId.optional(),
  })
  .strict();

export const walletTopUpStubCreditSchema = z
  .object({
    outcome: z.enum(["succeeded", "failed"]),
    organizationId: organizationId.optional(),
  })
  .strict();

export const walletTopUpCancelSchema = z
  .object({
    organizationId: organizationId.optional(),
  })
  .strict();

export const walletTopUpQuerySchema = z
  .object({
    currency,
    limit: z.coerce.number().int().min(1).max(100).optional(),
    organizationId: organizationId.optional(),
  })
  .strict();

export const walletOrderRefundSchema = z
  .object({
    orderId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/u, "Order id must be 1–128 URL-safe characters"),
  })
  .strict();

export const walletBalanceQuerySchema = z
  .object({
    currency,
    organizationId: organizationId.optional(),
  })
  .strict();

export const walletActivityQuerySchema = z
  .object({
    currency,
    limit: z.coerce.number().int().min(1).max(100).optional(),
    organizationId: organizationId.optional(),
  })
  .strict();

export const walletHeldQuerySchema = z
  .object({
    currency,
    organizationId: organizationId.optional(),
  })
  .strict();

/**
 * AUD-45: the seller release clock is server time only. The schema is strict, so a
 * caller-supplied `nowIso` is rejected instead of silently ignored.
 */
export const walletHoldReleaseSchema = z
  .object({
    organizationId: organizationId.optional(),
  })
  .strict();

export const walletHoldReleaseBatchSchema = z
  .object({
    nowIso: z.string().datetime().optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export const walletStaffGrantSchema = z
  .object({
    username: z
      .string()
      .min(3)
      .max(32)
      .regex(
        /^[a-zA-Z0-9_-]+$/u,
        "Username can only contain alphanumeric characters, underscores, and hyphens",
      ),
    amount: z.number().int().positive().max(100_000_000),
    currency,
    reason: z
      .string()
      .regex(/^[\p{L}\p{N}\p{P}\p{Zs}]{8,280}$/u, "Reason must be 8–280 characters"),
    idempotencyKey,
  })
  .strict();

export const walletIntentExpireBatchSchema = z
  .object({
    nowIso: z.string().datetime().optional(),
    maxAgeMs: z
      .number()
      .int()
      .min(60_000)
      .max(90 * 24 * 60 * 60 * 1000)
      .optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export const walletProviderIdSchema = providerId;

export const walletPayOrderSchema = z
  .object({
    orderId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/u, "Order id must be 1–128 URL-safe characters"),
  })
  .strict();

const productId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,160}$/u, "Product id must be 1–160 URL-safe characters");

const buildId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/u, "Build id must be 1–128 URL-safe characters");

const promoCode = z
  .string()
  .regex(/^[A-Za-z0-9]{4,16}$/u, "Promo code must be 4–16 letters or digits");

export const walletCheckoutSchema = z
  .object({
    productIds: z
      .array(productId)
      .min(1)
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length, "Product ids must be unique"),
    /** Optional published build bind for single-product checkout evidence. */
    buildId: buildId.optional(),
    /** Optional platform promo. Settlement rechecks the discount. */
    promoCode: promoCode.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.buildId && value.productIds.length !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "buildId requires exactly one productId",
        path: ["buildId"],
      });
    }
  });

export const walletPromoQuoteSchema = z
  .object({
    productIds: z
      .array(productId)
      .min(1)
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length, "Product ids must be unique"),
    buildId: buildId.optional(),
    promoCode,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.buildId && value.productIds.length !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "buildId requires exactly one productId",
        path: ["buildId"],
      });
    }
  });

export const walletPromoCreateSchema = z
  .object({
    code: promoCode,
    kind: z.enum(["percent", "fixed"]),
    percent: z.number().int().min(1).max(90).optional(),
    amount: z.number().int().min(1).max(100_000_000).optional(),
    currency: currency.optional(),
    maxRedemptions: z.number().int().min(1).max(100_000).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.kind === "percent") {
      if (
        value.percent === undefined ||
        value.amount !== undefined ||
        value.currency !== undefined
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Percent codes take a percent and no amount",
          path: ["percent"],
        });
      }
    } else if (
      value.amount === undefined ||
      value.currency === undefined ||
      value.percent !== undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Fixed codes take an amount and a currency",
        path: ["amount"],
      });
    }
  });

export const walletFxRateSchema = z
  .object({
    baseCurrency: currency,
    quoteCurrency: currency,
    baseAmount: z.number().int().min(1).max(100_000_000),
    quoteAmount: z.number().int().min(1).max(100_000_000),
  })
  .strict()
  .refine((value) => value.baseCurrency !== value.quoteCurrency, {
    message: "Exchange rate must use two currencies",
    path: ["quoteCurrency"],
  });

/** AUD-41: withdrawal is a fresh-auth action; the plaintext proof stays in the HTTP layer. */
const withdrawalCurrentPassword = z.string().min(1, "Current password is required").max(128);

export const walletWithdrawalCreateSchema = z
  .object({
    amount: z.number().int().positive().max(2_147_483_647),
    currency,
    providerId,
    idempotencyKey,
    organizationId: organizationId.optional(),
    currentPassword: withdrawalCurrentPassword,
  })
  .strict();

export const walletWithdrawalQuerySchema = z
  .object({
    currency,
    limit: z.coerce.number().int().min(1).max(100).optional(),
    organizationId: organizationId.optional(),
  })
  .strict();

export const walletWithdrawalCancelSchema = z
  .object({
    organizationId: organizationId.optional(),
    currentPassword: withdrawalCurrentPassword,
  })
  .strict();

export const walletWithdrawalStubSettleSchema = z
  .object({
    outcome: z.enum(["succeeded", "failed"]),
    organizationId: organizationId.optional(),
    currentPassword: withdrawalCurrentPassword,
  })
  .strict();

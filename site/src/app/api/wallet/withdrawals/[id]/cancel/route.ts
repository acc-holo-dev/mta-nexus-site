import { AppError } from "@nexus/domain";
import { freshAuthProofAccepted, freshAuthRequirement } from "@nexus/security";
import { walletWithdrawalCancelSchema } from "@nexus/validation";
import type { NextRequest } from "next/server";
import {
  walletPaymentService,
  walletSessionRequest,
} from "../../../../../../features/commerce/wallet-http";
import { readBoundedJson } from "../../../../../../lib/http/bounded-json";
import { withBrowserMutation } from "../../../../../../lib/http/browser-route-adapter";
import { authService } from "../../../../../../lib/services/accounts/auth-service";
import { isWalletWithdrawEnabled } from "../../../../../../lib/services/commerce/wallet-payment-service";

/**
 * AUD-41: session ownership never proves intent for a money-moving withdrawal. The proof
 * requirement is asserted before any account lookup or service call so a missing password can
 * never reach a database or provider write.
 */
async function requireWithdrawalPassword(
  actor: { email: string },
  currentPassword: string,
): Promise<string> {
  const requirement = freshAuthRequirement("withdrawal");
  if (!requirement.acceptedProofs.includes("current_password"))
    throw new AppError("Current password is required", 401, "FRESH_AUTH_REQUIRED");
  if (!freshAuthProofAccepted("withdrawal", "current_password"))
    throw new AppError("Current password is required", 401, "FRESH_AUTH_REQUIRED");
  const proof = await authService.confirmStaffActionPassword({
    email: actor.email,
    currentPassword,
  });
  return proof.expectedPasswordHash;
}

/**
 * Cancel an awaiting withdrawal and return escrow to available balance.
 * Org requires owner/admin. Dark unless NEXUS_WALLET_ENGINE=1 and NEXUS_WALLET_WITHDRAW=1.
 */
export const POST = withBrowserMutation(function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return walletSessionRequest(request, true, async (actor) => {
    if (!isWalletWithdrawEnabled()) {
      throw new AppError("Wallet withdrawals are disabled", 404, "WALLET_WITHDRAW_DISABLED");
    }
    const expected = request.headers.get("x-nexus-actor-id");
    if (!expected) throw new AppError("Actor precondition required", 428, "ACTOR_ID_REQUIRED");
    if (expected !== actor.id) throw new AppError("Actor changed", 409, "ACTOR_CHANGED");
    const intentId = (await params).id;
    if (!/^[A-Za-z0-9_-]{8,128}$/u.test(intentId)) {
      throw new AppError("Invalid wallet withdrawal", 400, "WALLET_WITHDRAW_INVALID");
    }
    const parsed = walletWithdrawalCancelSchema.safeParse(await readBoundedJson(request, 1024));
    if (!parsed.success) {
      throw new AppError("Invalid wallet withdrawal", 400, "WALLET_WITHDRAW_INVALID");
    }
    const { currentPassword } = parsed.data;
    const expectedPasswordHash = await requireWithdrawalPassword(actor, currentPassword);
    const accountId = await walletPaymentService.resolveSellerAccountId(
      actor,
      parsed.data.organizationId,
    );
    const { intent } = await walletPaymentService.cancelWithdrawal({
      intentId,
      accountId,
      expectedPasswordHash,
    });
    return {
      accountId,
      organizationId: parsed.data.organizationId ?? null,
      intent: {
        id: intent.id,
        status: intent.status,
        amount: intent.amount,
        currency: intent.currency,
        providerId: intent.providerId,
        escrowAccountId: intent.escrowAccountId,
      },
      actorId: actor.id,
    };
  });
});

import { AppError, UnauthorizedError } from "@nexus/domain";
import { criticalStaffAdminFreshAuthAction, freshAuthProofAccepted } from "@nexus/security";
import type { NextRequest } from "next/server";
import { userPlatformApi } from "../../../../../features/accounts/user-platform-api";
import { verificationRate } from "../../../../../features/trust/verification-workspace-api";
import { verificationDecisionSchema } from "../../../../../features/trust/verification-workspace-contract";
import { verificationDecisionError } from "../../../../../features/trust/verification-workspace-copy";
import {
  readBoundedJson,
  requireServerJsonContentType,
} from "../../../../../lib/http/bounded-json";
import { withBrowserMutation } from "../../../../../lib/http/browser-route-adapter";
import { authService } from "../../../../../lib/services/accounts/auth-service";
import { verificationWorkspaceService } from "../../../../../lib/services/moderation/verification-workspace-service";
import { z } from "zod";

/** AUD-35: plaintext proof stays out of audit/details and request logs. */
const currentPasswordField = z.string().min(1, "Current password is required").max(128);
const verificationDecisionWithProofSchema = verificationDecisionSchema.extend({
  currentPassword: currentPasswordField,
});

/**
 * AUD-35: session/role alone never proves sensitive staff intent. Mirrors `/api/admin/actions`:
 * the fresh-auth requirement is asserted first, then the supplied password is verified.
 */
async function requireStaffActionPassword(
  actor: { email: string },
  targetType: string,
  action: string,
  currentPassword: string,
): Promise<void> {
  const staffFreshAuth = criticalStaffAdminFreshAuthAction(targetType, action);
  if (!staffFreshAuth || !freshAuthProofAccepted(staffFreshAuth, "current_password"))
    throw new AppError("Current password is required", 401, "FRESH_AUTH_REQUIRED");
  await authService.confirmStaffActionPassword({ email: actor.email, currentPassword });
}
export const PATCH = withBrowserMutation(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    return userPlatformApi(
      request,
      async (actor) => {
        const { id } = await context.params;
        if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(id))
          throw new AppError("Invalid id", 400, "VALIDATION_ERROR");
        requireServerJsonContentType(request);
        await verificationRate(actor.id, "moderationAction");
        const parsed = verificationDecisionWithProofSchema.safeParse(
          await readBoundedJson(request),
        );
        if (!parsed.success) throw new AppError("Invalid decision", 400, "VALIDATION_ERROR");
        const token = request.cookies.get("nexus_session")?.value;
        if (!token) throw new UnauthorizedError();
        const { currentPassword, ...decision } = parsed.data;
        const targetAction = decision.decision === "approved" ? "approve" : "reject";
        await requireStaffActionPassword(actor, "verification", targetAction, currentPassword);
        return verificationWorkspaceService.decide(actor, id, decision, token);
      },
      200,
      verificationDecisionError,
    );
  },
);

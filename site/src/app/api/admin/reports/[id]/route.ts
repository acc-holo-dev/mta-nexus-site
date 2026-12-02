import { AppError, UnauthorizedError } from "@nexus/domain";
import { criticalStaffAdminFreshAuthAction, freshAuthProofAccepted } from "@nexus/security";
import type { NextRequest } from "next/server";
import { userPlatformApi } from "../../../../../features/accounts/user-platform-api";
import { reportId, reportRateLimit } from "../../../../../features/community/community-report-api";
import { communityReportDecisionSchema } from "../../../../../features/community/community-report-contract";
import {
  communityReportDecisionError,
  communityReportError,
} from "../../../../../features/community/community-report-copy";
import {
  readBoundedJson,
  requireServerJsonContentType,
} from "../../../../../lib/http/bounded-json";
import { withBrowserMutation } from "../../../../../lib/http/browser-route-adapter";
import { authService } from "../../../../../lib/services/accounts/auth-service";
import { communityReportService } from "../../../../../lib/services/community/community-report-service";
import { z } from "zod";

/** AUD-35: plaintext proof stays out of audit/details and request logs. */
const currentPasswordField = z.string().min(1, "Current password is required").max(128);
const communityReportDecisionWithProofSchema = communityReportDecisionSchema.extend({
  currentPassword: currentPasswordField,
});

/**
 * AUD-35: session/role alone never proves sensitive staff intent. Mirrors `/api/admin/actions`:
 * the fresh-auth requirement is asserted first, then the supplied password is verified.
 */
async function requireStaffActionPassword(
  actor: { email: string },
  action: string,
  currentPassword: string,
): Promise<void> {
  const staffFreshAuth = criticalStaffAdminFreshAuthAction("report", action);
  if (!staffFreshAuth || !freshAuthProofAccepted(staffFreshAuth, "current_password"))
    throw new AppError("Current password is required", 401, "FRESH_AUTH_REQUIRED");
  await authService.confirmStaffActionPassword({ email: actor.email, currentPassword });
}

type Context = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, context: Context) {
  return userPlatformApi(
    request,
    async (actor) => {
      const id = reportId((await context.params).id);
      await reportRateLimit(actor.id, "search");
      return communityReportService.detail(actor, id, true);
    },
    200,
    communityReportError,
  );
}
export const PATCH = withBrowserMutation(async (request: NextRequest, context: Context) => {
  return userPlatformApi(
    request,
    async (actor) => {
      const currentToken = request.cookies.get("nexus_session")?.value;
      if (!currentToken) throw new UnauthorizedError();
      const id = reportId((await context.params).id);
      requireServerJsonContentType(request);
      await reportRateLimit(actor.id, "moderationAction");
      const parsed = communityReportDecisionWithProofSchema.safeParse(
        await readBoundedJson(request),
      );
      if (!parsed.success) throw new AppError("Invalid decision", 400, "VALIDATION_ERROR");
      const { currentPassword, ...decision } = parsed.data;
      await requireStaffActionPassword(actor, decision.action, currentPassword);
      const result = await communityReportService.decide(actor, id, decision, currentToken);
      return {
        id: result.id,
        action: result.action,
        status: result.status,
        removed: result.removed,
      };
    },
    200,
    communityReportDecisionError,
  );
});

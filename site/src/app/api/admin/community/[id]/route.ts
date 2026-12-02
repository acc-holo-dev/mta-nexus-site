import { AppError, UnauthorizedError } from "@nexus/domain";
import { criticalStaffAdminFreshAuthAction, freshAuthProofAccepted } from "@nexus/security";
import type { NextRequest } from "next/server";
import { userPlatformApi } from "../../../../../features/accounts/user-platform-api";
import { moderationError } from "../../../../../features/community/community-moderation-copy";
import { reportRateLimit } from "../../../../../features/community/community-report-api";
import {
  moderationCommandSchema,
  parseModerationDetailQuery,
} from "../../../../../features/moderation/community-moderation-contract";
import {
  readBoundedJson,
  requireServerJsonContentType,
} from "../../../../../lib/http/bounded-json";
import { withBrowserMutation } from "../../../../../lib/http/browser-route-adapter";
import { authService } from "../../../../../lib/services/accounts/auth-service";
import { communityModerationService } from "../../../../../lib/services/community/community-moderation-service";
import { z } from "zod";

type Context = { params: Promise<{ id: string }> };

/** AUD-35: plaintext proof stays out of audit/details and request logs. */
const currentPasswordField = z.string().min(1, "Current password is required").max(128);
const moderationCommandWithProofSchema = moderationCommandSchema.extend({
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
  const staffFreshAuth = criticalStaffAdminFreshAuthAction("content", action);
  if (!staffFreshAuth || !freshAuthProofAccepted(staffFreshAuth, "current_password"))
    throw new AppError("Current password is required", 401, "FRESH_AUTH_REQUIRED");
  await authService.confirmStaffActionPassword({ email: actor.email, currentPassword });
}

export async function GET(request: NextRequest, { params }: Context) {
  return userPlatformApi(
    request,
    async (actor) => {
      if ([...request.nextUrl.searchParams.keys()].some((key) => key !== "cursor"))
        throw new AppError("Invalid history filters", 400, "VALIDATION_ERROR");
      const filters = parseModerationDetailQuery(request.nextUrl.searchParams);
      if (!filters) throw new AppError("Invalid history filters", 400, "VALIDATION_ERROR");
      await reportRateLimit(actor.id, "search");
      return communityModerationService.detail(actor, (await params).id, filters.cursor);
    },
    200,
    moderationError,
  );
}
export const POST = withBrowserMutation(async (request: NextRequest, { params }: Context) => {
  return userPlatformApi(
    request,
    async (actor) => {
      if (request.nextUrl.searchParams.size)
        throw new AppError("Unexpected command filters", 400, "VALIDATION_ERROR");
      requireServerJsonContentType(request);
      await reportRateLimit(actor.id, "moderationAction");
      const parsed = moderationCommandWithProofSchema.safeParse(
        await readBoundedJson(request, 16384),
      );
      if (!parsed.success)
        throw new AppError("Invalid moderation command", 400, "VALIDATION_ERROR");
      const token = request.cookies.get("nexus_session")?.value;
      if (!token) throw new UnauthorizedError();
      const { currentPassword, ...command } = parsed.data;
      await requireStaffActionPassword(actor, command.action, currentPassword);
      return communityModerationService.command(actor, (await params).id, command, token);
    },
    200,
    moderationError,
  );
});

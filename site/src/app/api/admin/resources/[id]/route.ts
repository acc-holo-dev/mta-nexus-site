import { AppError, ForbiddenError, UnauthorizedError } from "@nexus/domain";
import { criticalStaffAdminFreshAuthAction, freshAuthProofAccepted } from "@nexus/security";
import { resourceModerationCommandSchema } from "@nexus/validation";
import type { NextRequest } from "next/server";
import { resourceCommerceRequest } from "../../../../../features/resources/resource-commerce-http";
import { resourceControlPageQuery } from "../../../../../features/resources/resource-release-control-query";
import { readBoundedJson } from "../../../../../lib/http/bounded-json";
import { withBrowserMutation } from "../../../../../lib/http/browser-route-adapter";
import { authService } from "../../../../../lib/services/accounts/auth-service";
import { resourceModerationService } from "../../../../../lib/services/resources/resource-release-control-service";
import { z } from "zod";

/** AUD-35: plaintext proof stays out of audit/details and request logs. */
const currentPasswordField = z.string().min(1, "Current password is required").max(128);
const resourceModerationCommandWithProofSchema = resourceModerationCommandSchema.extend({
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
  const staffFreshAuth = criticalStaffAdminFreshAuthAction(
    "resource",
    action === "suspend" ? "suspend" : "restore",
  );
  if (!staffFreshAuth || !freshAuthProofAccepted(staffFreshAuth, "current_password"))
    throw new AppError("Current password is required", 401, "FRESH_AUTH_REQUIRED");
  await authService.confirmStaffActionPassword({ email: actor.email, currentPassword });
}
export function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return resourceCommerceRequest(request, false, async (actor) =>
    resourceModerationService.detail(
      actor,
      (await params).id,
      resourceControlPageQuery(request.nextUrl.searchParams),
    ),
  );
}
export const POST = withBrowserMutation(
  (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    return resourceCommerceRequest(request, true, async (actor) => {
      if (actor.role !== "admin" && actor.role !== "moderator") throw new ForbiddenError();
      const command = resourceModerationCommandWithProofSchema.safeParse(
        await readBoundedJson(request, 16384),
      );
      if (!command.success)
        throw new AppError("Invalid resource moderation", 400, "RESOURCE_MODERATION_INVALID");
      const token = request.cookies.get("nexus_session")?.value;
      if (!token) throw new UnauthorizedError();
      const { currentPassword, ...moderation } = command.data;
      await requireStaffActionPassword(actor, moderation.action, currentPassword);
      return resourceModerationService.command(actor, (await params).id, moderation, token);
    });
  },
);

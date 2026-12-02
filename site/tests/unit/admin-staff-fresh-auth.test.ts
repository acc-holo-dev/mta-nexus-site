import { AppError } from "@nexus/domain";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CORRECT = "correct-horse";

const state = vi.hoisted(() => ({
  user: { id: "usr_staff", email: "staff@nexus.test", role: "moderator" } as {
    id: string;
    email: string;
    role: string;
  } | null,
  allowed: true,
  confirm: vi.fn(),
  command: vi.fn(),
  decide: vi.fn(),
  resourceCommand: vi.fn(),
}));

vi.mock("../../src/lib/services/accounts/auth-service", () => ({
  authService: {
    getSession: async () => state.user,
    confirmStaffActionPassword: async (input: { email: string; currentPassword: string }) => {
      state.confirm(input);
      if (input.currentPassword !== CORRECT) {
        throw new AppError("Current password is incorrect", 401, "FRESH_AUTH_REQUIRED");
      }
      return { expectedPasswordHash: "hashed-password" };
    },
  },
}));

vi.mock("../../src/lib/services/community/community-moderation-service", () => ({
  communityModerationService: { command: state.command, detail: vi.fn() },
}));

vi.mock("../../src/lib/services/moderation/verification-workspace-service", () => ({
  verificationWorkspaceService: { decide: state.decide },
}));

vi.mock("../../src/lib/services/community/community-report-service", () => ({
  communityReportService: { decide: state.decide },
}));

vi.mock("../../src/lib/services/resources/resource-release-control-service", () => ({
  resourceModerationService: { command: state.resourceCommand, detail: vi.fn() },
}));

/** Keep the real fresh-auth policy table so our assertions run against production rules. */
vi.mock("@nexus/security", async () => {
  const actual = await vi.importActual<typeof import("@nexus/security")>("@nexus/security");
  return {
    ...actual,
    consumeRateLimit: async () => ({ success: state.allowed }),
    getClientIp: () => "127.0.0.1",
  };
});

import { POST as community } from "../../src/app/api/admin/community/[id]/route";
import { PATCH as reports } from "../../src/app/api/admin/reports/[id]/route";
import { POST as resources } from "../../src/app/api/admin/resources/[id]/route";
import { PATCH as verification } from "../../src/app/api/admin/verification/[id]/route";

const ORIGIN = "https://nexus.test";
const STAMP = "2026-12-01T09:00:00.000Z";
const REVISION = "a".repeat(64);

function request(method: "POST" | "PATCH", path: string, body: unknown) {
  return new NextRequest(`${ORIGIN}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      cookie: "nexus_session=staff-token",
      origin: ORIGIN,
      // `rejectUnsafeBrowserRequest` treats a same-origin/none site as a browser mutation.
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify(body),
  });
}

type Body = Record<string, unknown>;

const ROUTES = [
  {
    name: "community publish",
    path: "/api/admin/community/cnt_1",
    body: () => ({ action: "publish", notes: "Reviewed evidence", expectedUpdatedAt: STAMP }),
    call: (body: Body) =>
      community(request("POST", "/api/admin/community/cnt_1", body), {
        params: Promise.resolve({ id: "cnt_1" }),
      }),
    service: () => state.command,
    failureCode: "VALIDATION_ERROR",
  },
  {
    name: "verification approve",
    path: "/api/admin/verification/ver_1",
    body: () => ({ decision: "approved", reviewNotes: "Documents verified" }),
    call: (body: Body) =>
      verification(request("PATCH", "/api/admin/verification/ver_1", body), {
        params: Promise.resolve({ id: "ver_1" }),
      }),
    service: () => state.decide,
    failureCode: "VALIDATION_ERROR",
  },
  {
    name: "resource suspend",
    path: "/api/admin/resources/prd_1",
    body: () => ({ action: "suspend", reason: "Policy breach", expectedUpdatedAt: STAMP }),
    call: (body: Body) =>
      resources(request("POST", "/api/admin/resources/prd_1", body), {
        params: Promise.resolve({ id: "prd_1" }),
      }),
    service: () => state.resourceCommand,
    failureCode: "RESOURCE_MODERATION_INVALID",
  },
  {
    name: "report review",
    path: "/api/admin/reports/rpt_1",
    body: () => ({ action: "review", expectedStatus: "open", notes: "Triaged evidence" }),
    call: (body: Body) =>
      reports(request("PATCH", "/api/admin/reports/rpt_1", body), {
        params: Promise.resolve({ id: "rpt_1" }),
      }),
    service: () => state.decide,
    failureCode: "VALIDATION_ERROR",
  },
] as const;

describe("AUD-35 neighbouring staff routes require the current password", () => {
  beforeEach(() => {
    state.user = { id: "usr_staff", email: "staff@nexus.test", role: "moderator" };
    state.allowed = true;
    state.confirm.mockReset();
    state.command.mockReset().mockResolvedValue({ id: "cnt_1", status: "published" });
    state.decide.mockReset().mockResolvedValue({ id: "ok", status: "approved" });
    state.resourceCommand.mockReset().mockResolvedValue({ id: "prd_1", status: "suspended" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe.each(ROUTES)("$path", (route) => {
    it("rejects a missing current password before the row changes", async () => {
      const response = await route.call(route.body());
      // No password field: the route rejects it as an invalid command, well before the service.
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: route.failureCode });
      expect(route.service()).not.toHaveBeenCalled();
      expect(state.confirm).not.toHaveBeenCalled();
    });

    it("rejects a blank current password before the row changes", async () => {
      const response = await route.call({ ...route.body(), currentPassword: "   ".trim() });
      expect(response.status).toBe(400);
      expect(route.service()).not.toHaveBeenCalled();
      expect(state.confirm).not.toHaveBeenCalled();
    });

    it("rejects a wrong current password with 401 and never calls the service", async () => {
      const response = await route.call({ ...route.body(), currentPassword: "wrong-horse" });
      expect(response.status).toBe(401);
      const payload = await response.json();
      expect(payload.code).toBe("FRESH_AUTH_REQUIRED");
      expect(JSON.stringify(payload)).not.toContain("wrong-horse");
      expect(state.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ email: "staff@nexus.test", currentPassword: "wrong-horse" }),
      );
      expect(route.service()).not.toHaveBeenCalled();
    });

    it("performs the row change only after the password is proven", async () => {
      const response = await route.call({ ...route.body(), currentPassword: CORRECT });
      expect(response.status).toBe(200);
      expect(route.service()).toHaveBeenCalledTimes(1);
      // The plaintext proof is stripped; it must never reach the service or audit details.
      expect(JSON.stringify(route.service().mock.calls)).not.toContain(CORRECT);
      expect(JSON.stringify(route.service().mock.calls)).not.toContain("currentPassword");
    });
  });

  it("rejects an anonymous caller with 401", async () => {
    state.user = null;
    const response = await community(
      request("POST", "/api/admin/community/cnt_1", {
        action: "publish",
        notes: "Reviewed evidence",
        expectedUpdatedAt: STAMP,
        currentPassword: CORRECT,
      }),
      { params: Promise.resolve({ id: "cnt_1" }) },
    );
    expect(response.status).toBe(401);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.command).not.toHaveBeenCalled();
  });

  it("rejects a cross-site mutation with 403 before the password check", async () => {
    const crossSite = new NextRequest(`${ORIGIN}/api/admin/community/cnt_1`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "nexus_session=staff-token",
        origin: "https://evil.test",
        "sec-fetch-site": "cross-site",
      },
      body: JSON.stringify({
        action: "publish",
        notes: "Reviewed evidence",
        expectedUpdatedAt: STAMP,
        currentPassword: CORRECT,
      }),
    });
    const response = await community(crossSite, { params: Promise.resolve({ id: "cnt_1" }) });
    expect(response.status).toBe(403);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.command).not.toHaveBeenCalled();
  });

  it("keeps the rate-limit rejection ahead of the password check", async () => {
    state.allowed = false;
    const response = await community(
      request("POST", "/api/admin/community/cnt_1", {
        action: "publish",
        notes: "Reviewed evidence",
        expectedUpdatedAt: STAMP,
        currentPassword: CORRECT,
      }),
      { params: Promise.resolve({ id: "cnt_1" }) },
    );
    expect(response.status).toBe(429);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.command).not.toHaveBeenCalled();
  });

  it("never skips the proof for moderation-state transitions", async () => {
    // archive / reject / restore / remove_comment are all in CRITICAL_STAFF_ADMIN_ACTIONS.
    const cases = [
      {
        call: () =>
          community(
            request("POST", "/api/admin/community/cnt_1", {
              action: "archive",
              notes: "Superseded content",
              expectedUpdatedAt: STAMP,
            }),
            { params: Promise.resolve({ id: "cnt_1" }) },
          ),
        service: state.command,
      },
      {
        call: () =>
          verification(
            request("PATCH", "/api/admin/verification/ver_1", {
              decision: "rejected",
              reviewNotes: "Insufficient proof",
            }),
            { params: Promise.resolve({ id: "ver_1" }) },
          ),
        service: state.decide,
      },
      {
        call: () =>
          resources(
            request("POST", "/api/admin/resources/prd_1", {
              action: "release",
              reason: "Appeal accepted",
              expectedUpdatedAt: STAMP,
            }),
            { params: Promise.resolve({ id: "prd_1" }) },
          ),
        service: state.resourceCommand,
      },
      {
        call: () =>
          reports(
            request("PATCH", "/api/admin/reports/rpt_1", {
              action: "remove_comment",
              expectedStatus: "open",
              notes: "Abusive comment removed",
              expectedRevision: REVISION,
            }),
            { params: Promise.resolve({ id: "rpt_1" }) },
          ),
        service: state.decide,
      },
    ];

    for (const item of cases) {
      const response = await item.call();
      expect(response.status).toBe(400);
      expect(item.service).not.toHaveBeenCalled();
    }
    expect(state.confirm).not.toHaveBeenCalled();
  });
});

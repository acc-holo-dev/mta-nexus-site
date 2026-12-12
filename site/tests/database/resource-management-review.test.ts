import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../../packages/db/src/client", async () => {
  const { createResourceManagementDbMock } = await import("../helpers/resource-management-harness");
  return createResourceManagementDbMock();
});

import { BuildReviewDownloadRepository } from "../../packages/db/src/repositories/build-review-download";
import { builds } from "../../packages/db/src/schema";
import {
  artifact,
  resetResourceManagementState,
  row,
  resourceManagementState as state,
  updated,
} from "../helpers/resource-management-harness";

const review = new BuildReviewDownloadRepository();
const command = {
  actorId: "usr_mod",
  currentToken: "review_session",
  auditId: "aud_a",
  expected: artifact,
};
const currentSession = [["ses_a", new Date("2099-01-01")]];

beforeEach(() => {
  resetResourceManagementState();
});

it("authorizes reviewer evidence with live role and exact artifact before the audit commits", async () => {
  state.results = [
    [["prd_a"]],
    [["moderator"]],
    currentSession,
    [row(builds, artifact as unknown as Record<string, unknown>)],
    [],
  ];
  await review.authorize(command);
  expect(state.queries.map((query) => query.sql).join("\n")).toMatch(
    /products[\s\S]*for share[\s\S]*users[\s\S]*for share[\s\S]*sessions[\s\S]*for update[\s\S]*builds[\s\S]*for share[\s\S]*insert into "audit_events"/,
  );
});
it("denies a reviewer whose role was revoked while opening storage", async () => {
  state.results = [[["prd_a"]], [["user"]]];
  await expect(review.authorize(command)).rejects.toMatchObject({ statusCode: 403 });
  expect(state.queries.every((query) => !query.sql.startsWith("insert"))).toBe(true);
});
it.each([
  { status: "retired" },
  { status: "quarantined" },
  { storageKey: "private/changed.zip" },
  { scanStatus: "malicious" },
  { scanner: "different" },
  { scannedAt: new Date(updated) },
  { sha256Hash: "b".repeat(64) },
  { productId: "prd_b" },
])("denies changed reviewer evidence ($status $scanStatus $storageKey)", async (changed) => {
  state.results = [
    [["prd_a"]],
    [["moderator"]],
    currentSession,
    [row(builds, { ...artifact, ...changed })],
  ];
  await expect(review.authorize(command)).rejects.toMatchObject({ code: "BUILD_STATE_CHANGED" });
  expect(state.queries.every((query) => !query.sql.startsWith("insert"))).toBe(true);
});

it("denies a review command without an active initiating session before recording audit", async () => {
  state.results = [[["prd_a"]], [["moderator"]], []];
  await expect(review.authorize(command)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(state.queries.every((query) => !query.sql.startsWith("insert"))).toBe(true);
});

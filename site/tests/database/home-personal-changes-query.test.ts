import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ inbox: vi.fn(), watches: vi.fn(), follows: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../../node_modules/server-only/index.js", () => ({}));
vi.mock("@nexus/db", () => ({
  notificationRepository: { pageInbox: state.inbox },
  resourceReleaseWatchesRepository: { page: state.watches },
}));
vi.mock("../../src/lib/services/community/follow-workspace-service", () => ({
  followWorkspaceService: { page: state.follows },
}));

import { loadPersonalChangesSummary } from "../../src/features/shell/home-personal-changes-server";

it("reads one inbox snapshot to classify localized personal changes", async () => {
  state.inbox.mockResolvedValueOnce({
    items: [
      {
        id: "notice_1",
        title: "Release",
        message: "A new release",
        link: "/market/resource",
        category: "system",
        isRead: false,
        createdAt: "2026-10-11T00:00:00.000000Z",
        truncated: false,
        data: { kind: "resource_release", privateMarker: "do-not-expose" },
      },
    ],
    unreadCount: 1,
    olderCursor: null,
    newerCursor: null,
  });
  state.watches.mockResolvedValueOnce({ items: [] });
  state.follows.mockResolvedValueOnce({ items: [] });

  const result = await loadPersonalChangesSummary("actor", "en", false);

  expect(state.inbox).toHaveBeenCalledExactlyOnceWith("actor", {
    query: "",
    state: "unread",
    category: "all",
  });
  expect(result.status).toBe("ok");
  expect(result.items).toEqual([
    expect.objectContaining({ id: "notice_1", reason: "releaseWatch", href: "/market/resource" }),
  ]);
  expect(JSON.stringify(result)).not.toContain("do-not-expose");
});

it("keeps license, follower and reaction notices on their own labels", async () => {
  const cases = [
    {
      id: "license",
      kind: "license_term",
      category: "system",
      title: "License expiring",
      reason: "licenseTerm",
    },
    { id: "follower", kind: "", category: "follow", title: "New follower", reason: "newFollower" },
    {
      id: "reaction",
      kind: "content_reaction",
      category: "content",
      title: "Publication reaction",
      reason: "contentReaction",
    },
  ];
  state.inbox.mockResolvedValueOnce({
    items: cases.map(({ id, kind, category, title }) => ({
      id,
      title,
      category,
      message: "Notice details",
      link: `/market/${id}`,
      isRead: false,
      createdAt: "2026-10-11T00:00:00.000000Z",
      truncated: false,
      data: { kind },
    })),
    unreadCount: cases.length,
    olderCursor: null,
    newerCursor: null,
  });
  state.watches.mockResolvedValueOnce({ items: [] });
  state.follows.mockResolvedValueOnce({ items: [] });

  const result = await loadPersonalChangesSummary("actor", "en", false);
  expect(result.status).toBe("ok");
  expect(result.items.map(({ id, title, reason }) => ({ id, title, reason }))).toEqual(
    cases.map(({ id, title, reason }) => ({ id, title, reason })),
  );
});

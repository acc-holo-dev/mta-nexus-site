import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  fetch: vi.fn(),
  submitComment: vi.fn(),
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: () => {
    // The discussion is rendered as an element tree, so effects never run.
  },
  useState: (initial: unknown) => {
    const i = h.cursor++;
    if (!(i in h.slots)) h.slots[i] = initial;
    return [
      h.slots[i],
      (v: unknown) => {
        h.slots[i] = typeof v === "function" ? (v as (p: unknown) => unknown)(h.slots[i]) : v;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const i = h.cursor++;
    if (!(i in h.slots)) h.slots[i] = { current: initial };
    return h.slots[i];
  },
}));

vi.mock("next/navigation", () => ({ usePathname: () => "/content/nexus-site" }));

vi.mock("../../src/features/community/content-comment-client", async (original) => ({
  ...(await original<typeof import("../../src/features/community/content-comment-client")>()),
  submitContentCommentRequest: h.submitComment,
}));

vi.mock("../../src/features/community/discussion-compose-draft", () => ({
  clearDiscussionComposeDraft: vi.fn(),
  readDiscussionComposeDraft: vi.fn(),
  writeDiscussionComposeDraft: vi.fn(() => true),
}));

import { ContentDiscussion } from "../../src/features/community/components/content-discussion";
import { DiscussionCommentActions } from "../../src/features/community/components/discussion-comment-actions";
import { getDiscussionCopy } from "../../src/features/community/content-discussion-copy";

type Element = ReactElement<Record<string, unknown>>;

/** Slots follow the hook declaration order of `content-discussion.tsx`. */
const PAGE = 0;
const LOADING = 1;
const SEARCH = 3;
const ACTIVE_QUERY = 7;
const COMPOSE_TEXT = 15;
const DISPLAY_COUNT = 19;

const copy = getDiscussionCopy("en");
const initialCount = 12;

const hooks = [
  /* page */ null,
  /* loading */ false,
  /* readError */ "",
  /* search */ "",
  /* focusedId */ undefined,
  /* loginHref */ "/login",
  /* registerHref */ "/register",
  /* activeQuery */ { current: "" },
  /* readController */ { current: null },
  /* alive */ { current: true },
  /* writeError */ "",
  /* writeNeedsSignIn */ false,
  /* published */ false,
  /* submitting */ false,
  /* composeBootstrap */ { text: "", reply: null, restored: false, pendingIntent: null },
  /* text */ "",
  /* reply */ null,
  /* draftRestoreNotice */ false,
  /* loadedComposeFor */ { current: "cnt_a:guest" },
  /* displayCount */ initialCount,
  /* managingId */ null,
  /* managementSuccess */ "",
  /* readGuard */ { current: false },
  /* writeGuard */ { current: false },
  /* managementGuard */ { current: false },
  /* pendingIntent */ { current: null },
  /* pendingWrite */ false,
  /* textarea */ { current: null },
];

function comment(id: string) {
  return {
    id,
    text: `Body of ${id}`,
    parentId: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    author: { id: "usr_a", username: "holo", displayName: "Holo", avatarUrl: null },
    parent: null,
  };
}

function pageData(items: number, hasMore = false) {
  return {
    items: Array.from({ length: items }, (_, index) => comment(`c${index + 1}`)),
    hasMore,
    nextCursor: hasMore ? "cursor" : null,
  };
}

function nodes(n: ReactNode): Element[] {
  if (Array.isArray(n)) return n.flatMap(nodes);
  if (!n || typeof n !== "object" || !("props" in n)) return [];
  const e = n as Element;
  return [e, ...nodes(e.props.children as ReactNode)];
}

function render(count = initialCount, viewer?: { id: string; canModerate: boolean }) {
  h.cursor = 0;
  return nodes(
    ContentDiscussion({
      slug: "nexus-site",
      contentId: "cnt_a",
      locale: "en",
      count,
      viewer,
      initial: pageData(2, true) as never,
    }),
  );
}

function heading(tree: Element[]) {
  return tree.find((node) => node.type === "h2");
}

async function search(query: string, payload: unknown) {
  h.slots = [...hooks];
  h.slots[ACTIVE_QUERY] = { current: "" };
  h.slots[SEARCH] = query;
  h.fetch.mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
  const form = render().find((node) => node.type === "form");
  if (!form) throw new Error("Missing search form");
  const onSubmit = form.props.onSubmit as (event: { preventDefault: () => void }) => void;
  onSubmit({ preventDefault: () => undefined });
  // The submit handler starts `load` without returning it, so wait for the fetch round trip.
  await vi.waitFor(() => {
    if (!h.slots[PAGE]) throw new Error("discussion search still pending");
  });
  return { slots: h.slots, tree: render() };
}

beforeEach(() => {
  h.slots = [...hooks];
  h.cursor = 0;
  vi.clearAllMocks();
  vi.stubGlobal("fetch", h.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("shows the matched comment count for a single complete search page", async () => {
  const { slots, tree } = await search("flak", pageData(3));
  expect(slots[DISPLAY_COUNT]).toBe(3);
  expect(heading(tree)?.props.children).toEqual([copy.title, " (3)"]);
});

it("skips the count when the search response still has more pages", async () => {
  const { slots, tree } = await search("flak", pageData(3, true));
  expect(slots[DISPLAY_COUNT]).toBeNull();
  expect((heading(tree)?.props.children as ReactNode[])?.[0]).toBe(copy.title);
});

it("keeps the server comment count for an unfiltered page", async () => {
  const { slots } = await search("", pageData(3));
  expect(slots[DISPLAY_COUNT]).toBe(initialCount);
  expect(slots[PAGE]).toMatchObject({ hasMore: false });
});

it("does not restore the page-rendered zero after publishing the first comment", async () => {
  h.slots[PAGE] = pageData(0);
  h.slots[DISPLAY_COUNT] = 0;
  h.slots[COMPOSE_TEXT] = "First comment";
  h.submitComment.mockResolvedValue(undefined);
  h.fetch.mockResolvedValue(new Response(JSON.stringify(pageData(1)), { status: 200 }));

  const viewer = { id: "usr_a", canModerate: false };
  const form = render(0, viewer).find((node) => node.type === "form" && "aria-busy" in node.props);
  if (!form) throw new Error("Missing comment composer");
  const submit = form.props.onSubmit as (event: { preventDefault: () => void }) => Promise<void>;
  await submit({ preventDefault: () => undefined });

  expect(h.submitComment).toHaveBeenCalledOnce();
  expect(h.slots[PAGE]).toMatchObject({ items: [comment("c1")] });
  expect(heading(render(0, viewer))?.props.children).not.toContain(" (0)");
  expect(h.slots[DISPLAY_COUNT]).toBeNull();
});

it("keeps the original total invalid after removal and an unfiltered search", async () => {
  h.slots[PAGE] = { ...pageData(1), items: [{ ...comment("c1"), revision: "r1" }] };
  h.slots[DISPLAY_COUNT] = 1;
  h.fetch.mockResolvedValue(new Response(JSON.stringify(pageData(0)), { status: 200 }));

  const viewer = { id: "usr_a", canModerate: false };
  const tree = render(1, viewer);
  const actions = tree.find((node) => node.type === DiscussionCommentActions);
  if (!actions) throw new Error("Missing comment actions");
  (actions.props.onSaved as (value: undefined, revision: string) => void)(undefined, "r2");

  const form = render(1, viewer).find((node) => node.type === "form");
  if (!form) throw new Error("Missing search form");
  const submit = form.props.onSubmit as (event: { preventDefault: () => void }) => void;
  submit({ preventDefault: () => undefined });
  await vi.waitFor(() => {
    expect(h.slots[PAGE]).toMatchObject({ items: [], nextCursor: null });
    expect(h.fetch).toHaveBeenCalledOnce();
  });
  await vi.waitFor(() => expect(h.slots[LOADING]).toBe(false));
  expect(h.slots[DISPLAY_COUNT]).toBeNull();
});

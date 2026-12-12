import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0, fetch: vi.fn() }));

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

import { ContentDiscussion } from "../../src/features/community/components/content-discussion";
import { getDiscussionCopy } from "../../src/features/community/content-discussion-copy";

type Element = ReactElement<Record<string, unknown>>;

/** Slots follow the hook declaration order of `content-discussion.tsx`. */
const PAGE = 0;
const SEARCH = 3;
const ACTIVE_QUERY = 7;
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

function render() {
  h.cursor = 0;
  return nodes(
    ContentDiscussion({
      slug: "nexus-site",
      contentId: "cnt_a",
      locale: "en",
      count: initialCount,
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

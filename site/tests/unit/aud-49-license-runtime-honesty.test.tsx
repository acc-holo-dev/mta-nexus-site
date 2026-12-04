import { EmptyState, ErrorState } from "@nexus/ui";
import type { ReactElement, ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: () => {
    // The probe is rendered as an element tree, so effects never run.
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

import { getLicenseControlCopy } from "../../src/features/commerce/license-control-i18n";
import { LicenseRuntimeProbe } from "../../src/features/commerce/license-controls";

type Element = ReactElement<Record<string, unknown>>;

function nodes(n: ReactNode): Element[] {
  if (Array.isArray(n)) return n.flatMap(nodes);
  if (!n || typeof n !== "object" || !("props" in n)) return [];
  const e = n as Element;
  return [e, ...nodes(e.props.children as ReactNode)];
}

const token = `nxlt_${"a".repeat(43)}`;
const copy = getLicenseControlCopy("en");

function tree(context: unknown, error: string) {
  h.cursor = 0;
  h.slots = [context, 1, "", false, false, error, null, null];
  return nodes(LicenseRuntimeProbe({ licenseId: "lic_a", token, locale: "en" }));
}

function surface(nodes: Element[], component: unknown) {
  return nodes.filter((node) => node.type === component);
}

beforeEach(() => {
  h.slots = [];
  h.cursor = 0;
});

it("shows only the failure surface when the runtime config request fails", () => {
  const rendered = tree(null, copy.releaseFailed);
  expect(surface(rendered, ErrorState)).toHaveLength(1);
  expect(surface(rendered, ErrorState)[0].props).toMatchObject({
    title: copy.releaseFailed,
    description: copy.formErrorHint,
  });
  expect(surface(rendered, EmptyState)).toHaveLength(0);
});

it("keeps the empty surface for a parsed page without eligible builds", () => {
  const rendered = tree(
    { page: 1, totalPages: 1, serverId: "srv_a", productId: "prd_a", items: [] },
    "",
  );
  expect(surface(rendered, EmptyState)).toHaveLength(1);
  expect(surface(rendered, EmptyState)[0].props).toMatchObject({
    title: copy.releaseEmpty,
    description: copy.formErrorHint,
  });
  expect(surface(rendered, ErrorState)).toHaveLength(0);
});

it("keeps the release form for a parsed page with eligible builds", () => {
  const rendered = tree(
    {
      page: 1,
      totalPages: 1,
      serverId: "srv_a",
      productId: "prd_a",
      items: [{ id: "bld_a", version: "1.6.0", sha256Hash: "b".repeat(64) }],
    },
    "",
  );
  expect(surface(rendered, EmptyState)).toHaveLength(0);
  expect(surface(rendered, ErrorState)).toHaveLength(0);
  const options = rendered.filter((node) => node.type === "option");
  expect(options).toHaveLength(1);
  expect(options[0].props.value).toBe("bld_a");
});

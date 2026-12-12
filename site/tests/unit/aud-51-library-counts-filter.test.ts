/**
 * AUD-51 regression - "the library tab counters ignore the title search".
 *
 * Before the fix `pageByUser` applied the search needle to the page query and to
 * the filtered `total`, while the `all / ready / unavailable` counters were
 * computed over the whole library. A filtered page therefore advertised counters
 * for rows the list did not contain, and the sidebar disagreed with the rows.
 *
 * This host has no PostgreSQL, so the test does not read rows back. It drives the
 * real repository through a pg-proxy drizzle client that renders the actual SQL,
 * then asserts the counters query carries the same title predicate and the same
 * needle parameter as the page query. The reply rows are scripted, so the proof is
 * about the statements the repository emits, not about Postgres evaluation.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Recorded = { sql: string; params: unknown[] };

const state = vi.hoisted(() => ({
  queries: [] as Recorded[],
  results: [] as unknown[][],
}));

vi.mock("../../packages/db/src/client", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  const database = drizzle(async (statement, params) => {
    state.queries.push({ sql: statement, params: (params ?? []) as unknown[] });
    return { rows: state.results.shift() ?? [] };
  });
  return { db: database };
});

import { UserLibraryRepository } from "../../packages/db/src/repositories/user-library";

const repo = new UserLibraryRepository();

/** LIKE patterns the repository bound into a statement. */
function likePatterns(recorded: Recorded): string[] {
  return recorded.params.filter(
    (value): value is string => typeof value === "string" && value.startsWith("%"),
  );
}

function itemRow(resourceId: string) {
  return {
    resourceId,
    addedAt: new Date("2026-12-01T00:00:00.000Z"),
    title: "Flak Cannon",
    slug: "flak-cannon",
    version: "1.6.0",
    downloadable: true,
    buildId: null,
    selectionMode: "latest",
  };
}

beforeEach(() => {
  state.queries.length = 0;
  state.results.length = 0;
});

describe("AUD-51 library counters honour the title search", () => {
  it("filters the counters with the same needle as the page", async () => {
    state.results.push([{ all: 2, ready: 1, unavailable: 1 }]);
    state.results.push([{ total: 2 }]);
    state.results.push([itemRow("res_a"), itemRow("res_b")]);

    const page = await repo.pageByUser("usr_aud51", 1, "all", 10, "flak");

    expect(state.queries).toHaveLength(3);
    const [counters, filteredTotal, rows] = state.queries as [Recorded, Recorded, Recorded];

    expect(counters.sql).toContain("ILIKE");
    expect(counters.sql).toContain("ESCAPE");
    expect(filteredTotal.sql).toContain("ILIKE");
    expect(rows.sql).toContain("ILIKE");

    // The very same needle reaches every statement, so the counters cannot drift
    // from the rows they are supposed to summarise.
    expect(likePatterns(counters)).toEqual(["%flak%"]);
    expect(likePatterns(counters)).toEqual(likePatterns(filteredTotal));
    expect(likePatterns(counters)).toEqual(likePatterns(rows));

    expect(page.counts).toEqual({ all: 2, ready: 1, unavailable: 1 });
    expect(page.total).toBe(2);
    expect(page.items).toHaveLength(2);
  });

  it("escapes LIKE metacharacters once for the counters and the page", async () => {
    state.results.push([{ all: 1, ready: 1, unavailable: 0 }]);
    state.results.push([{ total: 1 }]);
    state.results.push([itemRow("res_literal")]);

    await repo.pageByUser("usr_aud51", 1, "ready", 10, "50%_off");

    const [counters, , rows] = state.queries as [Recorded, Recorded, Recorded];
    expect(likePatterns(counters)).toEqual(["%50\\%\\_off%"]);
    expect(likePatterns(rows)).toEqual(likePatterns(counters));
  });

  it("caps the needle at 80 characters for the counters and the page", async () => {
    state.results.push([{ all: 1, ready: 1, unavailable: 0 }]);
    state.results.push([{ total: 1 }]);
    state.results.push([itemRow("res_long")]);

    await repo.pageByUser("usr_aud51", 1, "all", 10, `  ${"x".repeat(120)}  `);

    const [counters, , rows] = state.queries as [Recorded, Recorded, Recorded];
    const [needle] = likePatterns(counters);
    expect(needle).toBe(`%${"x".repeat(80)}%`);
    expect(likePatterns(rows)).toEqual(likePatterns(counters));
  });

  it("leaves the counters unfiltered when the needle has no printable characters", async () => {
    state.results.push([{ all: 4, ready: 3, unavailable: 1 }]);
    state.results.push([itemRow("res_c"), itemRow("res_d")]);

    const page = await repo.pageByUser("usr_aud51", 1, "all", 10, String.fromCharCode(7, 0, 27));

    // No needle means no `total` round-trip: the counters already are the total.
    expect(state.queries).toHaveLength(2);
    const [counters, rows] = state.queries as [Recorded, Recorded];
    expect(counters.sql).toContain("WHERE TRUE");
    expect(counters.sql).not.toContain("ILIKE");
    expect(rows.sql).not.toContain("ILIKE");
    expect(likePatterns(counters)).toEqual([]);
    expect(page.total).toBe(4);
    expect(page.counts).toEqual({ all: 4, ready: 3, unavailable: 1 });
  });
});

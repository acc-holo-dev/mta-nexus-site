import { afterEach, describe, expect, it, vi } from "vitest";

// The seller release path must never accept a caller clock. These are static
// guarantees over the shipped source; behavioural proof that a forged future
// `nowIso` is refused lives in aud-45-hold-release-clock.test.ts (HTTP).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("AUD-45 seller release clock is server time only", () => {
  it("keeps nowIso out of the seller-facing release schema", () => {
    const source = read("site/packages/validation/src/wallet-payments.ts");
    const match = /export const walletHoldReleaseSchema = ([^;]*);/u.exec(source);
    expect(match).not.toBeNull();
    const schema = match?.[1] ?? "";
    // Rejecting unknown keys means a supplied nowIso fails the parse instead of
    // being silently dropped, so the request is a hard 400.
    expect(schema).toContain(".strict()");
    expect(schema).not.toContain("nowIso");
  });

  it("keeps the admin batch schema clock injectable", () => {
    const source = read("site/packages/validation/src/wallet-payments.ts");
    const match = /export const walletHoldReleaseBatchSchema = ([^;]*);/u.exec(source);
    expect(match?.[1] ?? "").toContain("nowIso");
  });

  it("gives the service no way to accept a seller clock", () => {
    const source = read("site/src/lib/services/commerce/wallet-payment-service.ts");
    const match = /async releaseMaturedHolds\(([^)]*)\)/u.exec(source);
    expect(match).not.toBeNull();
    expect(match?.[1]).toBe("sellerAccountId: string");
  });

  it("stamps server time inside the seller repository method", () => {
    const source = read("site/packages/db/src/repositories/wallet-seller-holds.ts");
    const start = source.indexOf("async releaseMaturedForSeller");
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, start + 400);
    expect(body).toContain("new Date().toISOString()");
    // The seller method must not forward a caller clock into the shared release.
    expect(body).not.toMatch(/nowIso: input\.nowIso/u);
  });

  it("does not let the route forward a request clock", () => {
    const source = read("site/src/app/api/wallet/holds/release-matured/route.ts");
    expect(source).toContain("releaseMaturedHolds(sellerAccountId)");
    // A comment may name nowIso; actual code must never read one from the body.
    expect(source).not.toMatch(/parsed\.data\.nowIso|body\??\.nowIso/u);
  });

  it("leaves the operator batch path free to pass an explicit clock", () => {
    const source = read("site/src/lib/services/commerce/wallet-payment-service.ts");
    expect(source).toMatch(/releaseMaturedHoldsBatch\(input: \{[^}]*nowIso\?: string;/u);
  });
});

// Guard against a regression that reintroduces vi.fn() coupling in this file.
afterEach(() => {
  vi.restoreAllMocks();
});

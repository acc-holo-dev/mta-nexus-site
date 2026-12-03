import { walletTopUpCreateSchema } from "@nexus/validation";
import { describe, expect, it } from "vitest";

// AUD-03: the return path is stored and later handed to the provider. The
// schema promises a same-origin path, so any value whose WHATWG origin differs
// from the fixed local origin must fail safeParse.

function topUpWith(returnPath: string) {
  return {
    amount: 500,
    currency: "EUR",
    providerId: "stub",
    idempotencyKey: "idem_aud03",
    returnPath,
  };
}

const ORIGIN = "https://nexus.invalid";

describe("AUD-03 top-up return path keeps the local origin", () => {
  it("accepts ordinary same-origin paths", () => {
    for (const returnPath of [
      "/",
      "/workspace/wallet",
      "/wallet?tab=topups",
      "/a/b/c#fragment",
      "/a/../b",
    ]) {
      const parsed = walletTopUpCreateSchema.safeParse(topUpWith(returnPath));
      expect(parsed.success, returnPath).toBe(true);
    }
  });

  it("documents the parser behaviour the guard defends against", () => {
    // Tabs, carriage returns and newlines are dropped while resolving, so the
    // raw values below really do leave the local origin without the guard.
    for (const returnPath of ["/\t/evil.example", "/\n/evil.example", "/\r/evil.example"]) {
      expect(new URL(returnPath, ORIGIN).origin).not.toBe(ORIGIN);
    }
    expect(new URL("/..//evil.example", ORIGIN).origin).toBe(ORIGIN);
    expect(new URL("/..//evil.example", ORIGIN).pathname).toBe("//evil.example");
  });

  it("rejects control characters that the parser would strip", () => {
    for (const returnPath of ["/\t/evil.example", "/\n/evil.example", "/\r/evil.example"]) {
      const parsed = walletTopUpCreateSchema.safeParse(topUpWith(returnPath));
      expect(parsed.success, JSON.stringify(returnPath)).toBe(false);
    }
  });

  it("rejects paths that collapse into a protocol-relative path", () => {
    for (const returnPath of [
      "/..//evil.example",
      "/%2e%2e//evil.example",
      "/foo/..//evil.example/phish?x=1",
      "//evil.example/phish",
    ]) {
      const parsed = walletTopUpCreateSchema.safeParse(topUpWith(returnPath));
      expect(parsed.success, returnPath).toBe(false);
    }
  });

  it("rejects absolute URLs, backslashes and over-long paths", () => {
    for (const returnPath of [
      "https://evil.example/phish",
      "http://evil.example",
      "//evil.example",
      "/\\evil.example",
      `/${"a".repeat(512)}`,
      "",
    ]) {
      const parsed = walletTopUpCreateSchema.safeParse(topUpWith(returnPath));
      expect(parsed.success, returnPath).toBe(false);
    }
  });

  it("still rejects the open-redirect return path used by the HTTP test", () => {
    const parsed = walletTopUpCreateSchema.safeParse(topUpWith("//evil.example/phish"));
    expect(parsed.success).toBe(false);
  });
});

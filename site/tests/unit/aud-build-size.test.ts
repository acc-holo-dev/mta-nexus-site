import { describe, expect, it } from "vitest";
import { getDictionary } from "../../src/lib/i18n";
import { formatBuildSize } from "../../src/lib/i18n/build-size";

describe("AUD-52 one archive size per byte count", () => {
  it("renders the same number and unit on the card and in the version history", () => {
    for (const bytes of [1, 512, 1024, 1025, 50 * 1024, 1024 * 1024 - 1]) {
      const ru = formatBuildSize(bytes, "ru");
      expect(ru).toBe(formatBuildSize(bytes, "en"));
      expect(ru).toMatch(/^\d+ KiB$/);
    }
  });

  it("rounds up so a small archive is never shown as empty", () => {
    expect(formatBuildSize(1, "en")).toBe("1 KiB");
    expect(formatBuildSize(100, "en")).toBe("1 KiB");
    expect(formatBuildSize(1025, "en")).toBe("2 KiB");
  });

  it("does not render a zero or non-positive size as a size", () => {
    for (const locale of ["ru", "en"] as const) {
      const unknown = getDictionary(locale).errors.unknownMarker;
      for (const bytes of [0, -1, -1024, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
        const text = formatBuildSize(bytes, locale);
        expect(text).toBe(unknown);
        expect(text).not.toMatch(/KB|KiB|MB|MiB/);
      }
    }
  });

  it("switches to MiB above one mebibyte with one decimal", () => {
    expect(formatBuildSize(1024 * 1024, "en")).toBe("1.0 MiB");
    expect(formatBuildSize(1536 * 1024, "en")).toBe("1.5 MiB");
  });
});

describe("AUD-54 small archive in the quarantine queue", () => {
  it("never renders a sub-0.05 MiB archive as 0.0 MB", () => {
    const sizes = [1, 1024, 50 * 1024, 51 * 1024, Math.round(0.05 * 1024 * 1024) - 1];
    for (const bytes of sizes) {
      const text = formatBuildSize(bytes, "en");
      expect(text).not.toMatch(/^0\.0/);
      expect(text).not.toMatch(/MB$/);
      expect(text).toBe(formatBuildSize(bytes, "ru"));
    }
  });
});

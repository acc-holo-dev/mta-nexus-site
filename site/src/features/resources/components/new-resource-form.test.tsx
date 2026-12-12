import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_TYPES } from "@nexus/domain";
import { MTA_VERSION_PATTERN } from "@nexus/validation";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { getDictionary } from "../../../lib/i18n";
import { PRODUCT_PUBLISHING_KEYS } from "../product-type-labels";

const state = vi.hoisted(() => ({ locale: "en" as "en" | "ru" }));
vi.mock("../../shell/locale", () => ({
  useNexusLocale: () => ({ locale: state.locale, dictionary: getDictionary(state.locale) }),
}));

import { NewResourceForm } from "./new-resource-form";

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "new-resource-form.tsx"),
  "utf8",
);

it.each(["en", "ru"] as const)("offers every supported resource type in %s", (locale) => {
  state.locale = locale;
  const html = renderToStaticMarkup(<NewResourceForm actorId="author" />);
  const select = html.match(/<select[^>]*name="type"[^>]*>(.*?)<\/select>/s)?.[1];
  expect(select).toBeDefined();
  expect(select?.match(/<option\b/g)).toHaveLength(PRODUCT_TYPES.length);
  for (const type of PRODUCT_TYPES) {
    expect(select).toContain(`value="${type}"`);
    expect(select).toContain(getDictionary(locale).publishing[PRODUCT_PUBLISHING_KEYS[type]]);
  }
});

it.each(["en", "ru"] as const)("renders localized build constraints in %s", (locale) => {
  state.locale = locale;
  const html = renderToStaticMarkup(<NewResourceForm actorId="author" />);
  const copy = getDictionary(locale).publishing;

  expect(html).toContain('pattern="v?[0-9]+\\.[0-9]+(\\.[0-9]+)?(-[a-zA-Z0-9.]+)?"');
  expect(html).toContain('pattern="1\\.[0-9]+(\\.[0-9]+)?(-[0-9]+(\\.[0-9]+){1,2})?"');
  expect(html).toContain('accept=".zip,.rar,.7z,.lua"');
  expect(html).toContain(copy.buildFileRequirements.replace("{maxFileSize}", "64"));
  expect(html).toContain("min-h-11");
  expect(html).toContain("min-w-0");
  expect(html).toContain("overflow-x-clip");
});

const MTA_TARGET_PATTERN = String.raw`1\.[0-9]+(\.[0-9]+)?(-[0-9]+(\.[0-9]+){1,2})?`;

it("accepts exactly the MTA versions the shared validator accepts", () => {
  const html = renderToStaticMarkup(<NewResourceForm actorId="author" />);
  expect(html).toContain(`pattern="${MTA_TARGET_PATTERN}"`);

  const form = new RegExp(`^(?:${MTA_TARGET_PATTERN})$`, "u");
  const samples = [
    "1.6",
    "1.6.0",
    "1.6.0-9",
    "1.6.0-9.22279",
    "1.6.0-9.22279.0",
    "2.0",
    "1",
    "1.6.0-",
    "1.6.0-9-",
    "1.6.0-9.22279.0.1",
    "1.6.0.1",
    "v1.6.0",
    " 1.6.0",
    "1.6.0-9.22279.0x",
    "",
  ];
  for (const sample of samples) {
    expect(form.test(sample), sample).toBe(MTA_VERSION_PATTERN.test(sample));
  }

  expect(form.test("1.6.0-9.22279.0")).toBe(true);
  expect(form.test("2.0")).toBe(false);
});

it("locks new resource form honesty to ErrorState without ad-hoc alerts", () => {
  expect(source).toContain("ErrorState");
  expect(source).toContain("copy.errorMayHaveCompleted");
  expect(source).toContain("copy.resultMayBeUnknown");
  expect(source).not.toContain("The submission may have completed");
  expect(source).not.toContain('role="alert"');
});

it("locks new resource native selects to fieldControlClass without h-10 chrome", () => {
  expect(source).toContain("fieldControlClass");
  expect(source).toContain('className: "min-h-11"');
  expect(source).not.toContain("h-10");
  expect(source).not.toMatch(/const controlClass\s*=/u);
});

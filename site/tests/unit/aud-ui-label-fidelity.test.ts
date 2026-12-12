import { describe, expect, it } from "vitest";

import { getWalletCopy, walletIntentStatusLabel } from "../../src/features/commerce/wallet-i18n";
import { discoveryStreamHref } from "../../src/features/discovery/discovery-stream-contract";
import {
  getResourceReleaseControlCopy,
  resourceBuildStatusLabel,
  resourceStatusLabel,
} from "../../src/features/library/resource-release-control-i18n";
import { getDictionary } from "../../src/lib/i18n";
import { legal } from "../../src/lib/i18n/ru/legal";

const CYRILLIC = /[\u0400-\u04FF]/;

const PRODUCT_STATUSES = ["draft", "pending_review", "published", "suspended", "archived"] as const;
const BUILD_STATUSES = [
  "draft",
  "testing",
  "pending_review",
  "published",
  "quarantined",
  "retired",
  "suspended",
  "archived",
] as const;

function collectTitles(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") return out;
  if (Array.isArray(value)) {
    for (const item of value) collectTitles(item, out);
    return out;
  }
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (key === "title" && typeof nested === "string") out.push(nested);
      else collectTitles(nested, out);
    }
  }
  return out;
}

function streamParams(href: string): URLSearchParams {
  return new URL(href, "https://nexus.invalid").searchParams;
}

const STREAM_STATE = {
  type: "servers",
  query: "ffa",
  verified: true,
  language: "ru",
  region: "eu",
  gameMode: "race",
} as const;

describe("AUD-33 Russian legal section titles", () => {
  it("keeps every Russian legal section title in Russian", () => {
    const titles = collectTitles(legal);
    expect(titles.length).toBeGreaterThanOrEqual(20);
    for (const title of titles) expect(title).toMatch(CYRILLIC);
    expect(titles).toContain(
      "\u0425\u0440\u0430\u043d\u0438\u043c\u0430\u044f \u0441\u0442\u043e\u0438\u043c\u043e\u0441\u0442\u044c site wallet",
    );
    expect(titles).not.toContain("Stored value site wallet");
  });
});

describe("AUD-46 discovery stream tab links", () => {
  it("keeps the active filters when the current tab is selected", () => {
    const params = streamParams(discoveryStreamHref({ ...STREAM_STATE }));
    expect(params.get("type")).toBe("servers");
    expect(params.get("q")).toBe("ffa");
    expect(params.get("verified")).toBe("1");
    expect(params.get("language")).toBe("ru");
    expect(params.get("region")).toBe("eu");
    expect(params.get("gameMode")).toBe("race");
    expect(params.has("cursor")).toBe(false);
  });

  it("keeps q and verified and drops the cursor when another tab is selected", () => {
    for (const type of ["creators", "organizations"] as const) {
      const params = streamParams(discoveryStreamHref({ ...STREAM_STATE, type }));
      expect(params.get("type")).toBe(type);
      expect(params.get("q")).toBe("ffa");
      expect(params.get("verified")).toBe("1");
      expect(params.has("cursor")).toBe(false);
      expect(params.has("language")).toBe(false);
      expect(params.has("region")).toBe(false);
      expect(params.has("gameMode")).toBe(false);
    }
  });
});

describe("AUD-47 resource and build status labels", () => {
  it("labels every product status in the active locale", () => {
    for (const status of PRODUCT_STATUSES) {
      const ru = resourceStatusLabel("ru", status);
      expect(ru).toMatch(CYRILLIC);
      expect(ru).not.toBe(status);
      const en = resourceStatusLabel("en", status);
      expect(en).not.toBe(status);
      expect(en).not.toMatch(CYRILLIC);
    }
  });

  it("labels the selected build status instead of the machine code", () => {
    for (const status of BUILD_STATUSES) {
      const ru = resourceBuildStatusLabel("ru", status);
      expect(ru).toMatch(CYRILLIC);
      expect(ru).not.toBe(status);
      const en = resourceBuildStatusLabel("en", status);
      expect(en).not.toBe(status);
      expect(en).not.toMatch(CYRILLIC);
    }
    expect(resourceBuildStatusLabel("ru", "quarantined")).not.toBe(
      resourceBuildStatusLabel("en", "quarantined"),
    );
  });

  it("never falls back to the machine code for an unknown status", () => {
    for (const locale of ["ru", "en"] as const) {
      const unknown = resourceStatusLabel(locale, "made_up_status");
      expect(unknown).toBe(getResourceReleaseControlCopy(locale).unknown);
      expect(unknown).not.toBe("made_up_status");
      expect(resourceBuildStatusLabel(locale, "made_up_status")).toBe(unknown);
    }
  });
});

describe("AUD-48 wallet receipt status labels", () => {
  it("shows the wallet list label on both receipts", () => {
    const cases = [
      ["awaiting_provider", "statusAwaiting"],
      ["succeeded", "statusSucceeded"],
      ["failed", "statusFailed"],
      ["cancelled", "statusCancelled"],
    ] as const;
    for (const locale of ["ru", "en"] as const) {
      const copy = getWalletCopy(locale);
      for (const [status, key] of cases) {
        const label = walletIntentStatusLabel(locale, status);
        expect(label).toBe(copy[key]);
        expect(label).not.toBe(status);
        expect(label.length).toBeGreaterThan(0);
      }
      expect(walletIntentStatusLabel(locale, "created")).toBe(copy.statusCreated);
    }
    expect(walletIntentStatusLabel("ru", "awaiting_provider")).toMatch(CYRILLIC);
    expect(walletIntentStatusLabel("ru", "succeeded")).not.toBe(
      walletIntentStatusLabel("en", "succeeded"),
    );
  });
});

it("keeps the Russian notification and quarantine descriptions localized", () => {
  const { settings, admin } = getDictionary("ru");
  expect(settings.notificationDescription).toContain("уведомления безопасности и аккаунта");
  expect(settings.contentUpdatesDescription).toContain("Заглушение объекта");
  expect(admin.quarantineNotifyDownloaders).toContain("инцидент безопасности");
  expect(
    [
      settings.notificationDescription,
      settings.contentUpdatesDescription,
      admin.quarantineNotifyDownloaders,
    ].join(" "),
  ).not.toMatch(/mute|snooze|security|push|watch|malware/iu);
});

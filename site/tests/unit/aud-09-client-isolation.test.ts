import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * AUD-09: every `*-client-isolation` rule must see a *foreign* server entry.
 *
 * Two levels are checked on purpose:
 *  - regex level: the rule `to.path` (the same string dependency-cruiser feeds to
 *    `new RegExp`) matches foreign server entries and still tolerates the
 *    cross-feature client ports that real client code imports today;
 *  - end to end: a throwaway fixture is actually cruised by dependency-cruiser so
 *    `client file -> foreign server entry -> @nexus/db` is reported as a violation.
 *
 * The regex level alone cannot prove the rule is wired into the config, and the
 * fixture alone does not document which paths the rule deliberately allows, so
 * both are asserted.
 */

type IsolationRule = { name: string; from: { path: string }; to: { path: string } };

type CruiseDependency = {
  module: string;
  resolved: string;
  couldNotResolve?: boolean;
  rules?: Array<{ name: string; severity: string }>;
};

type CruiseModule = { source: string; dependencies: CruiseDependency[] };

const require = createRequire(import.meta.url);
const repoRoot = process.cwd();

// Literal specifier on purpose: scripts/test-projects.mjs treats a non-literal
// `require(...)`/`import(...)` as an unknown import and would classify this file
// as a database test, so it would never run in the `unit` project.
const rawConfig = require("../../../.dependency-cruiser.cjs") as {
  forbidden: Array<{ name: string; from: { path?: string }; to: { path?: string } }>;
};

const isolationRules: IsolationRule[] = rawConfig.forbidden
  .filter((rule) => rule.name.endsWith("-client-isolation"))
  .map((rule) => ({
    name: rule.name,
    from: { path: rule.from.path ?? "" },
    to: { path: rule.to.path ?? "" },
  }));

const EXPECTED_RULE_NAMES = [
  "accounts",
  "commerce",
  "community",
  "library",
  "moderation",
  "notifications",
  "organizations",
  "servers",
  "shell",
  "support",
  "trust",
]
  .map((feature) => `${feature}-client-isolation`)
  .sort();

function ruleByName(ruleName: string): IsolationRule {
  const rule = isolationRules.find((candidate) => candidate.name === ruleName);
  if (!rule) {
    throw new Error(`missing rule ${ruleName}`);
  }
  return rule;
}

function ownerFeature(ruleName: string): string {
  return ruleName.slice(0, -"-client-isolation".length);
}

/** A server entry that does not belong to the rule's own feature. */
function foreignServerFile(ruleName: string): string {
  const foreignFeature = ownerFeature(ruleName) === "commerce" ? "accounts" : "commerce";
  return `site/src/features/${foreignFeature}/acquire-page-server.ts`;
}

function toRegex(ruleName: string): RegExp {
  return new RegExp(ruleByName(ruleName).to.path, "u");
}

describe("AUD-09 client isolation rules see foreign server entries", () => {
  it("declares one *-client-isolation rule per feature", () => {
    expect(isolationRules.map((rule) => rule.name).sort()).toEqual(EXPECTED_RULE_NAMES);
  });

  it("matches a foreign *-server.ts entry in every isolation rule", () => {
    for (const rule of isolationRules) {
      const foreign = foreignServerFile(rule.name);
      const target = toRegex(rule.name);
      expect(target.test(foreign), `${rule.name} must flag ${foreign}`).toBe(true);
      const foreignNested = foreign.replace(/acquire-page-server\.ts$/u, "server/page.ts");
      expect(target.test(foreignNested), `${rule.name} must flag ${foreignNested}`).toBe(true);
      const foreignFlat = foreign.replace(/acquire-page-server\.ts$/u, "server.ts");
      expect(target.test(foreignFlat), `${rule.name} must flag ${foreignFlat}`).toBe(true);
    }
  });

  it("keeps flagging a feature's own server entries from its client files", () => {
    // The widened `to.path` must not swallow the rule's own server-entry branch.
    // commerce is the documented exception: its `from.path` is a curated list of
    // client files and its `to.path` names foreign server entries only, so own
    // server entries were never flagged there (verified: commerce own servers
    // flagged = 0 before and after this change).
    for (const rule of isolationRules) {
      const ownClient = `site/src/features/${ownerFeature(rule.name)}/components/leak.ts`;
      expect(new RegExp(rule.from.path, "u").test(ownClient), rule.name).toBe(true);
      const ownServer = `site/src/features/${ownerFeature(rule.name)}/server/page.ts`;
      expect(toRegex(rule.name).test(ownServer), `${rule.name} and ${ownServer}`).toBe(
        rule.name !== "commerce-client-isolation",
      );
    }
  });

  it("accounts isolation still allows the cross-feature client ports real code imports", () => {
    // Every entry below is imported by site/src/features/accounts client code today
    // (components/developer-profile-editor.tsx, profile-privacy-editor.tsx,
    // public-profile-form.tsx, settings-page-client.tsx) or is a shell UI port that
    // accounts clients re-export. They must stay allowed, i.e. must not match `to.path`.
    //
    // Pre-existing caveat, preserved on purpose: the allowlist lookahead already holds
    // an empty alternative (a doubled "||" before notifications/preferences.ts$), so
    // that branch matches nothing and every entry below is allowed today without the
    // entry doing any work. The non-match assertions are therefore weak, so the test
    // also asserts each entry is still present verbatim in the source: silently
    // deleting one must fail here instead of passing because nothing matches.
    const allowedByAccountsClients = [
      "site/src/features/community/user-platform-client.ts",
      "site/src/features/community/user-platform-contract.ts",
      "site/src/features/community/user-platform-copy.ts",
      "site/src/features/notifications/preferences.ts",
      "site/src/features/notifications/notification-preferences-confirmation.ts",
      "site/src/features/trust/verification-workspace-copy.ts",
      "site/src/features/support/support-http.ts",
      "site/src/features/support/support-idempotency.ts",
      "site/src/features/support/support-retry.ts",
      "site/src/features/shell/action-confirm-checkbox.ts",
      "site/src/features/shell/auth-return.ts",
      "site/src/features/shell/confirm-action.ts",
      "site/src/features/shell/guest-auth.ts",
      "site/src/features/shell/locale.ts",
      "site/src/features/shell/session.ts",
    ];
    const target = toRegex("accounts-client-isolation");
    for (const allowed of allowedByAccountsClients) {
      expect(target.test(allowed), `accounts client must be able to import ${allowed}`).toBe(false);
    }
    const normalized = ruleByName("accounts-client-isolation").to.path.replaceAll("\\", "");
    const shellGroup = /shell\/\((?:\?:)?([^)]*)\)\.ts\$/u.exec(normalized)?.[1] ?? "";
    for (const allowed of allowedByAccountsClients) {
      const relative = allowed.replace(/^site\/src\/features\//u, "");
      if (relative.startsWith("shell/")) {
        expect(shellGroup, `shell allowlist must keep ${relative}`).toContain(
          relative.slice("shell/".length).replace(/\.ts$/u, ""),
        );
      } else {
        expect(normalized, `${relative} must stay in the accounts allowlist`).toContain(relative);
      }
    }
  });

  it("reports client -> foreign server entry -> @nexus/db as a violation", () => {
    const fixture = mkdtempSync(join(tmpdir(), "aud09-client-isolation-"));
    try {
      const write = (relativePath: string, content: string): void => {
        const absolute = join(fixture, relativePath);
        mkdirSync(dirname(absolute), { recursive: true });
        writeFileSync(absolute, content, "utf8");
      };
      write(
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: {
            module: "esnext",
            moduleResolution: "bundler",
            paths: { "@nexus/db": ["./site/packages/db/src/index.ts"] },
          },
        }),
      );
      write("site/packages/db/src/index.ts", "export const db = { row: 1 };\n");
      // Hop 1 target: a foreign server entry that legitimately reaches @nexus/db.
      write(
        "site/src/features/commerce/acquire-page-server.ts",
        'import { db } from "@nexus/db";\nexport const load = (): number => db.row;\n',
      );
      // Hop 1 source: an accounts client file (matched by `from.path` of the rule).
      write(
        "site/src/features/accounts/components/leak.ts",
        'export { load } from "../../commerce/acquire-page-server";\n',
      );

      const cruiser = resolve(
        repoRoot,
        "node_modules/dependency-cruiser/bin/dependency-cruiser.mjs",
      );
      const result = spawnSync(
        process.execPath,
        [
          cruiser,
          "--config",
          resolve(repoRoot, ".dependency-cruiser.cjs"),
          "--output-type",
          "json",
          "site/src/features/accounts/components/leak.ts",
        ],
        { cwd: fixture, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
      );
      expect(result.status, result.stderr).toBe(0);

      const report = JSON.parse(result.stdout) as { modules: CruiseModule[] };
      const client = report.modules.find(
        (module) => module.source === "site/src/features/accounts/components/leak.ts",
      );
      expect(client, "crusied client module").toBeDefined();

      const firstHop = client?.dependencies.find(
        (dependency) => dependency.resolved === "site/src/features/commerce/acquire-page-server.ts",
      );
      expect(firstHop?.couldNotResolve, "client -> foreign server entry must resolve").not.toBe(
        true,
      );
      const firstHopRules = (firstHop?.rules ?? []).map((rule) => rule.name);
      expect(firstHopRules).toContain("accounts-client-isolation");

      const server = report.modules.find(
        (module) => module.source === "site/src/features/commerce/acquire-page-server.ts",
      );
      expect(server, "crusied foreign server module").toBeDefined();
      const secondHop = server?.dependencies.find(
        (dependency) => dependency.module === "@nexus/db",
      );
      expect(secondHop?.couldNotResolve, "server entry -> @nexus/db must resolve").not.toBe(true);
      expect(secondHop?.resolved).toBe("site/packages/db/src/index.ts");
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});

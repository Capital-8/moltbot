import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../test/helpers/temp-dir.js";
import {
  resolveIncompleteNpmReinstall,
  resolveNpmReinstallSpec,
  uniqueNpmReinstallOwners,
} from "./npm-reinstall-spec.js";
import { seedInstalledPluginIndex } from "./test-helpers/installed-plugin-index.js";

const temps = useAutoCleanupTempDirTracker(afterEach);

it("restores the saved selector only for the exact version of a missing managed install", async () => {
  const stateDir = temps.make("openclaw-npm-reinstall-");
  const project = path.join(stateDir, "npm");
  const installPath = path.join(project, "node_modules", "demo");
  const env = { ...process.env, OPENCLAW_STATE_DIR: stateDir };
  fs.mkdirSync(installPath, { recursive: true });
  fs.writeFileSync(
    path.join(project, "package.json"),
    JSON.stringify({ dependencies: { demo: "1.2.3" } }),
  );
  await seedInstalledPluginIndex(
    { demo: { source: "npm", spec: "demo@latest", installPath, integrity: "sha512-saved" } },
    { stateDir, candidates: [] },
  );
  expect(await resolveIncompleteNpmReinstall("demo@1.2.3", env)).toEqual({
    recordSpec: "demo@latest",
    expectedPluginId: "demo",
    expectedIntegrity: "sha512-saved",
  });
  expect(await resolveIncompleteNpmReinstall("demo@1.2.4", env)).toBeUndefined();
  fs.writeFileSync(path.join(installPath, "package.json"), '{"name":"demo","version":"1.2.3"}');
  expect(await resolveIncompleteNpmReinstall("demo@1.2.3", env)).toBeUndefined();
});

it("withholds an exact project dependency when the ledger identifies a different package", () => {
  expect(
    resolveNpmReinstallSpec(
      { source: "npm", spec: "@old/demo@latest" },
      "@new/demo",
      "/unused",
      "1.2.3",
    ),
  ).toBeUndefined();
});

it("withholds package-only guidance when two install IDs could own the command", () => {
  const record = { source: "npm" as const, spec: "demo@latest" };
  expect(
    uniqueNpmReinstallOwners({
      first: { ...record, installPath: "/first/node_modules/demo" },
      second: { ...record, installPath: "/second/node_modules/demo" },
    }).get("demo"),
  ).toBeNull();
});

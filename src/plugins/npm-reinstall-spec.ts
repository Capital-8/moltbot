import path from "node:path";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { formatCliCommand } from "../cli/command-format.js";
import type { PluginInstallRecord } from "../config/types.plugins.js";
import { resolveUserPath } from "../infra/home-dir.js";
import { isExactSemverVersion, parseRegistryNpmSpec } from "../infra/npm-registry-spec.js";
import {
  expectedIntegrityForUpdate,
  readInstalledPackageManifest,
} from "../infra/package-update-utils.js";
import { pathMayExistSync } from "../infra/path-existence.js";
import { resolveDefaultPluginNpmDir } from "./install-paths.js";
import { resolveManagedPluginNpmPackage } from "./installed-plugin-npm-roots.js";

/** An npm package argument can identify only one saved install owner. */
export function uniqueNpmReinstallOwners(records: Record<string, PluginInstallRecord>) {
  const owners = new Map<string, [string, PluginInstallRecord] | null>();
  for (const entry of Object.entries(records)) {
    const record = entry[1];
    if (record.source !== "npm") {
      continue;
    }
    const name =
      parseRegistryNpmSpec(record.spec ?? "")?.name ??
      record.resolvedName ??
      parseRegistryNpmSpec(record.resolvedSpec ?? "")?.name;
    if (name) {
      owners.set(name, owners.has(name) ? null : entry);
    }
  }
  return owners;
}

/** Resolve an exact artifact from the ledger or the owning managed project's dependency. */
export function resolveNpmReinstallSpec(
  record: PluginInstallRecord,
  packageName: string,
  projectRoot: string,
  projectDependency?: unknown,
): string | undefined {
  const resolved = parseRegistryNpmSpec(record.resolvedSpec ?? "");
  const saved = parseRegistryNpmSpec(record.spec ?? "");
  const names = [record.resolvedName, resolved?.name, saved?.name].filter(Boolean);
  if (!names.length || names.some((name) => name !== packageName) || (record.spec && !saved)) {
    return undefined;
  }
  if (resolved?.selectorKind === "exact-version") {
    return resolved.raw;
  }
  const version = [record.resolvedVersion, record.version].find(
    (v) => v && isExactSemverVersion(v),
  );
  if (version) {
    return parseRegistryNpmSpec(`${packageName}@${version.trim()}`)?.raw;
  }
  if (saved?.selectorKind === "exact-version") {
    return saved.raw;
  }
  const dependency =
    projectDependency ??
    asOptionalRecord(readInstalledPackageManifest(projectRoot)?.dependencies)?.[packageName];
  if (typeof dependency === "string" && isExactSemverVersion(dependency)) {
    const spec = parseRegistryNpmSpec(`${packageName}@${dependency.trim()}`);
    return spec?.selectorKind === "exact-version" ? spec.raw : undefined;
  }
  return undefined;
}

export function formatNpmReinstallCommand(spec: string, env?: NodeJS.ProcessEnv): string {
  return formatCliCommand(`openclaw plugins install npm:${spec} --force --no-enable`, env);
}

/** An exact install preserves the saved selector only when replacing a missing managed package. */
export function missingManagedNpmReinstallSpec(
  pluginId: string,
  record: PluginInstallRecord,
  owners: ReturnType<typeof uniqueNpmReinstallOwners>,
  env?: NodeJS.ProcessEnv,
) {
  if (!record.installPath) {
    return undefined;
  }
  const packageDir = resolveUserPath(record.installPath, env);
  if (pathMayExistSync(path.join(packageDir, "package.json"))) {
    return undefined;
  }
  const managed = resolveManagedPluginNpmPackage(resolveDefaultPluginNpmDir(env), packageDir);
  return managed && owners.get(managed.packageName)?.[0] === pluginId
    ? resolveNpmReinstallSpec(record, managed.packageName, managed.projectRoot)
    : undefined;
}

/** Capture the saved selector before the installer replaces a missing payload. */
export async function resolveIncompleteNpmReinstall(
  spec: string,
  env: NodeJS.ProcessEnv | undefined,
  expectedPluginId?: string,
) {
  const target = parseRegistryNpmSpec(spec);
  if (target?.selectorKind !== "exact-version") {
    return undefined;
  }
  const { readPersistedInstalledPluginIndexInstallRecordsAsync } =
    await import("./installed-plugin-index-records.js");
  const records = await readPersistedInstalledPluginIndexInstallRecordsAsync({ env });
  const owners = uniqueNpmReinstallOwners(records ?? {});
  const match = owners.get(target.name);
  if (!match) {
    return undefined;
  }
  const [pluginId, record] = match;
  if (
    (expectedPluginId && expectedPluginId !== pluginId) ||
    missingManagedNpmReinstallSpec(pluginId, record, owners, env) !== target.raw
  ) {
    return undefined;
  }
  return {
    recordSpec: record.spec ?? target.raw,
    expectedPluginId: pluginId,
    expectedIntegrity: expectedIntegrityForUpdate(target.raw, record.integrity),
  };
}

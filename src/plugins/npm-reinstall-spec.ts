import path from "node:path";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import type { PluginInstallRecord } from "../config/types.plugins.js";
import { resolveUserPath } from "../infra/home-dir.js";
import { isExactSemverVersion, parseRegistryNpmSpec } from "../infra/npm-registry-spec.js";
import { pathMayExistSync } from "../infra/path-existence.js";
import { resolveDefaultPluginNpmDir } from "./install-paths.js";
import { resolveManagedPluginNpmPackage } from "./installed-plugin-npm-roots.js";
import { readSafePackageManifest } from "./plugin-peer-link-target.js";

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
export async function resolveNpmReinstallSpec(
  record: PluginInstallRecord,
  packageName: string,
  projectRoot: string,
  projectDependency?: unknown,
): Promise<string | undefined> {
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
    asOptionalRecord(
      (await readSafePackageManifest(projectRoot).catch(() => null))?.dependencies,
    )?.[packageName];
  if (typeof dependency === "string" && isExactSemverVersion(dependency)) {
    const spec = parseRegistryNpmSpec(`${packageName}@${dependency.trim()}`);
    return spec?.selectorKind === "exact-version" ? spec.raw : undefined;
  }
  return undefined;
}

/** Capture the saved selector before the installer replaces a missing payload. */
export async function resolveIncompleteNpmReinstall(
  spec: string,
  env: NodeJS.ProcessEnv | undefined,
  expectedPluginId?: string,
): Promise<{ recordSpec: string; expectedPluginId: string } | undefined> {
  const target = parseRegistryNpmSpec(spec);
  if (target?.selectorKind !== "exact-version") {
    return undefined;
  }
  const { readPersistedInstalledPluginIndexInstallRecordsAsync } =
    await import("./installed-plugin-index-records.js");
  const records = await readPersistedInstalledPluginIndexInstallRecordsAsync({ env });
  const match = uniqueNpmReinstallOwners(records ?? {}).get(target.name);
  if (!match) {
    return undefined;
  }
  const [pluginId, record] = match;
  if (
    (expectedPluginId && expectedPluginId !== pluginId) ||
    !record.installPath ||
    (record.resolvedName && record.resolvedName !== target.name)
  ) {
    return undefined;
  }
  const packageDir = resolveUserPath(record.installPath, env);
  const managed = resolveManagedPluginNpmPackage(resolveDefaultPluginNpmDir(env), packageDir);
  if (
    managed?.packageName !== target.name ||
    pathMayExistSync(path.join(packageDir, "package.json"))
  ) {
    return undefined;
  }
  if ((await resolveNpmReinstallSpec(record, target.name, managed.projectRoot)) === target.raw) {
    return { recordSpec: record.spec ?? target.raw, expectedPluginId: pluginId };
  }
  return undefined;
}

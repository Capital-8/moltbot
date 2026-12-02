import type { PluginInstallRecord } from "../config/types.plugins.js";
import { isExactSemverVersion, parseRegistryNpmSpec } from "../infra/npm-registry-spec.js";

/** The artifact to restore may be exact even when the recorded update selector floats. */
export function resolveNpmReinstallSpec(record: PluginInstallRecord, packageName: string) {
  const resolved = parseRegistryNpmSpec(record.resolvedSpec ?? "");
  const requested = parseRegistryNpmSpec(record.spec ?? "");
  const recordedName = record.resolvedName || resolved?.name || requested?.name;
  const version =
    recordedName === packageName
      ? [record.resolvedVersion, record.version].find(
          (value) => value && isExactSemverVersion(value),
        )
      : undefined;
  const exactVersion = version
    ? parseRegistryNpmSpec(`${packageName}@${version.trim()}`)
    : undefined;
  return [
    resolved?.selectorKind === "exact-version" ? resolved : undefined,
    exactVersion,
    requested,
    resolved,
  ].find((candidate) => candidate?.name === packageName)?.raw;
}

/** Keep update intent only for a policy-preserving reinstall of the same npm release. */
export function retainedNpmReinstallSelector(
  previous: PluginInstallRecord | undefined,
  installed: PluginInstallRecord,
  reinstallSpec: string | undefined,
): string | undefined {
  if (!reinstallSpec || previous?.source !== "npm" || installed.source !== "npm") {
    return undefined;
  }
  const target = parseRegistryNpmSpec(reinstallSpec);
  const saved = parseRegistryNpmSpec(previous.spec ?? "");
  if (
    target?.selectorKind === "exact-version" &&
    saved?.name === target.name &&
    saved.selectorKind !== "exact-version" &&
    (!previous.resolvedName || previous.resolvedName === target.name) &&
    (!installed.resolvedName || installed.resolvedName === target.name) &&
    (installed.resolvedVersion ?? installed.version)?.replace(/^v/u, "") ===
      target.selector?.replace(/^v/u, "") &&
    resolveNpmReinstallSpec(previous, target.name) === target.raw
  ) {
    return saved.raw;
  }
  return undefined;
}

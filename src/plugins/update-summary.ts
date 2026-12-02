import type { OpenClawConfig } from "../config/types.openclaw.js";
import { resolveDefaultPluginExtensionsDir } from "./install-paths.js";
import { attachPluginInstallOwnerMigrations } from "./install-transaction.js";
import { reconcileRegisteredOpenClawHostLinks } from "./plugin-peer-link.js";
import type {
  PluginUpdateLogger,
  PluginUpdateOutcome,
  PluginUpdateSummary,
} from "./update-source.js";

export async function finalizePluginUpdateSummary(params: {
  config: OpenClawConfig;
  changed: boolean;
  outcomes: PluginUpdateOutcome[];
  ranNpmInstaller: boolean;
  logger: PluginUpdateLogger;
  installOwnerMigrations: Readonly<Record<string, string>>;
  beforePersistentApply?: () => void;
  beforePersistentEffect?: () => void | Promise<void>;
}): Promise<PluginUpdateSummary> {
  let changed = params.changed;
  if (params.ranNpmInstaller) {
    const repaired = await reconcileRegisteredOpenClawHostLinks({
      mode: "repair",
      installRecords: params.config.plugins?.installs ?? {},
      extensionsDir: resolveDefaultPluginExtensionsDir(),
      logger: params.logger,
      beforePersistentApply: params.beforePersistentApply,
      beforePersistentEffect: params.beforePersistentEffect,
      onPackageReadError: (error, packageDir) => {
        params.logger.warn?.(
          `Could not repair openclaw peer link at ${packageDir}: ${String(error)}`,
        );
      },
    });
    changed = repaired.repaired > 0 || changed;
  }
  const summary = { config: params.config, changed, outcomes: params.outcomes };
  return Object.keys(params.installOwnerMigrations).length > 0
    ? attachPluginInstallOwnerMigrations(summary, params.installOwnerMigrations)
    : summary;
}

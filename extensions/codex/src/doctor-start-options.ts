import { resolveDefaultModelForAgent } from "openclaw/plugin-sdk/agent-runtime";
import { listAgentIds, resolveAgentDir } from "openclaw/plugin-sdk/agent-scope-runtime";
import { resolveEffectiveAgentRuntime } from "openclaw/plugin-sdk/command-auth-native";
import type { OpenClawConfig } from "openclaw/plugin-sdk/health";
import { readCodexPluginConfig } from "./app-server/config-parsing.js";
import {
  resolveCodexAppServerRuntimeOptions,
  resolveCodexAppServerStartOptionsForAgent,
  resolveOpenClawExecPolicyForCodexAppServer,
  type CodexAppServerStartOptions,
} from "./app-server/config.js";
import {
  isManagedCodexDesktopCommand,
  resolveManagedCodexAppServerStartOptions,
} from "./app-server/managed-binary.js";
import { resolveCodexNativeExecutionPolicy } from "./app-server/native-execution-policy.js";

/** Selects the same local agent or passive-catalog command for both Doctor probes. */
export async function resolveCodexDoctorStartOptions(params: {
  cfg: OpenClawConfig;
  env: NodeJS.ProcessEnv;
  pluginRoot: string;
  managedOnly?: boolean;
  localAgentIds?: readonly string[];
}): Promise<
  { status: "selected"; start: CodexAppServerStartOptions } | { status: "skipped"; reason: string }
> {
  const pluginConfig = readCodexPluginConfig(params.cfg.plugins?.entries?.codex?.config);
  const { start, remoteWorkspaceRoot } = resolveCodexAppServerRuntimeOptions({
    pluginConfig,
    env: params.env,
  });
  if (params.localAgentIds && remoteWorkspaceRoot) {
    return { status: "skipped", reason: "Codex tools use a remote workspace." };
  }
  if (start.transport !== "stdio") {
    return { status: "skipped", reason: "Codex uses a remote app-server transport." };
  }
  if (params.managedOnly && start.commandSource !== "managed") {
    return { status: "skipped", reason: "Codex uses a custom app-server command." };
  }
  const candidates: CodexAppServerStartOptions[] = [];
  for (const agentId of params.localAgentIds ?? listAgentIds(params.cfg)) {
    const model = resolveDefaultModelForAgent({ cfg: params.cfg, agentId });
    if (
      !model ||
      resolveEffectiveAgentRuntime({
        cfg: params.cfg,
        provider: model.provider,
        modelId: model.model,
        agentId,
      }) !== "codex"
    ) {
      continue;
    }
    const agentDir = resolveAgentDir(params.cfg, agentId, params.env);
    if (params.localAgentIds) {
      const placement = resolveCodexNativeExecutionPolicy({
        config: params.cfg,
        agentId,
        sessionEntry: null,
      });
      if (!placement.nativeToolSurfaceAllowed) {
        continue;
      }
      const execPolicy = resolveOpenClawExecPolicyForCodexAppServer({
        config: params.cfg,
        agentId,
      });
      if (execPolicy.mode === "deny" || execPolicy.mode === "allowlist") {
        continue;
      }
      const runtime = resolveCodexAppServerRuntimeOptions({
        pluginConfig,
        env: params.env,
        execPolicy,
        config: params.cfg,
        modelProvider: model.provider,
        model: model.model,
        agentDir,
      });
      if (runtime.sandbox !== "workspace-write") {
        continue;
      }
    }
    candidates.push(
      resolveCodexAppServerStartOptionsForAgent({
        startOptions: start,
        agentDir,
        env: params.env,
      }),
    );
  }
  if (
    !params.localAgentIds &&
    params.cfg.plugins?.entries?.codex?.enabled === true &&
    pluginConfig.sessionCatalog?.enabled !== false
  ) {
    // Passive catalogs use the package even when no agent routes turns through Codex.
    candidates.push({ ...start, managedCommandOrder: "package-only" });
  }
  for (const candidate of candidates) {
    // Doctor verifies the shipped package every install falls back to, never a
    // user-installed Codex, so update checks stay independent of PATH.
    const resolved = await resolveManagedCodexAppServerStartOptions(candidate, {
      pluginRoot: params.pluginRoot,
      preferInstalled: false,
    });
    if (!isManagedCodexDesktopCommand(resolved.command)) {
      return { status: "selected", start: resolved };
    }
  }
  return {
    status: "skipped",
    reason: candidates.length
      ? "Only desktop-owned Codex commands are configured."
      : params.localAgentIds
        ? "No local Codex agent uses workspace-write."
        : "No local Codex runtime is configured.",
  };
}

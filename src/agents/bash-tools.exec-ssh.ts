import fs from "node:fs/promises";
import { formatHostForUrl } from "../infra/net/hostname.js";
import { resolveSshClient } from "../infra/ssh-client.js";
import {
  buildRemoteCommand,
  createSshSandboxSessionFromSettings,
  disposeSshSandboxSession,
  runSshSandboxCommand,
} from "./sandbox/ssh.js";
import {
  resolveSshMachineCredentials,
  SshMachineCredentialError,
  type ExecMachine,
} from "./ssh-machine-credentials.js";

export async function runSshMachineCommand(params: {
  machine: ExecMachine;
  argv: string[];
  timeoutMs: number;
  signal?: AbortSignal;
}) {
  const command = resolveSshClient();
  if (!command) {
    throw new Error("OpenClaw couldn’t find the SSH client on this computer.");
  }
  const credentials = resolveSshMachineCredentials(params.machine);
  const timeout = params.timeoutMs > 0 ? AbortSignal.timeout(params.timeoutMs) : undefined;
  const { user, host, port } = params.machine.settings;
  const session = await createSshSandboxSessionFromSettings({
    target: `${user}@${formatHostForUrl(host)}:${port}`,
    command,
    strictHostKeyChecking: true,
    updateHostKeys: false,
    ...(credentials && {
      identityData: credentials.identityData,
      signIn: {
        identityPassphrase: credentials.identityPassphrase,
        password: credentials.password,
      },
    }),
  });
  try {
    const { code, stdout, stderr } = await runSshSandboxCommand({
      session,
      remoteCommand: buildRemoteCommand(params.argv),
      allowFailure: true,
      signal:
        timeout && params.signal
          ? AbortSignal.any([timeout, params.signal])
          : (timeout ?? params.signal),
    });
    const errorOutput = stderr.toString("utf8");
    if (code === 255) {
      const clientLog = session.clientLogPath
        ? await fs.readFile(session.clientLogPath, "utf8").catch(() => "")
        : errorOutput;
      if (
        credentials &&
        clientLog
          .split(/\r?\n/)
          .some((line) => line.startsWith(`${user}@${host}: Permission denied (`))
      ) {
        throw new SshMachineCredentialError(
          params.machine.name,
          "the machine rejected the saved password or key. The command did not run.",
        );
      }
      return {
        success: false,
        exitCode: null,
        hostKeyFailed: clientLog.includes("Host key verification failed"),
      };
    }
    return {
      success: code === 0,
      exitCode: code,
      stdout: stdout.toString("utf8"),
      stderr: errorOutput,
    };
  } catch (error) {
    if (!timeout?.aborted || params.signal?.aborted) {
      throw error;
    }
    return { success: false, timedOut: true };
  } finally {
    await disposeSshSandboxSession(session);
  }
}

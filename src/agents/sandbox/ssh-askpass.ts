import fs from "node:fs/promises";
import path from "node:path";

const ASKPASS_SCRIPT = `#!/bin/sh
dir=\${0%/*}
key=$(printf '%.100s' "$dir/identity")
case "$1" in
  "Enter passphrase for key '$key"*) file=passphrase ;;
  *[Nn]ew\\ *[Pp]assword*) exit 1 ;;
  *[Pp]assword*) file=password ;;
  *) exit 1 ;;
esac
exec cat "$dir/$file"
`;

export type SshSignIn = {
  identityPassphrase?: string;
  password?: string;
};

export async function writeSshAskpass(
  dir: string,
  signIn: SshSignIn,
): Promise<NodeJS.ProcessEnv | undefined> {
  const secrets = [
    ["passphrase", signIn.identityPassphrase],
    ["password", signIn.password],
  ] as const;
  if (secrets.every(([, value]) => value === undefined)) {
    return undefined;
  }
  for (const [filename, value] of secrets) {
    if (value !== undefined) {
      await fs.writeFile(path.join(dir, filename), `${value}\n`, { encoding: "utf8", mode: 0o600 });
    }
  }
  const askpass = path.join(dir, "askpass");
  await fs.writeFile(askpass, ASKPASS_SCRIPT, { encoding: "utf8", mode: 0o700 });
  return { SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: "force" };
}

export function sshSignInConfigLines(signIn: SshSignIn, hasIdentity: boolean): string[] {
  const methods = [
    ...(hasIdentity ? ["publickey"] : []),
    ...(signIn.password === undefined ? [] : ["password", "keyboard-interactive"]),
  ];
  return [
    `  PreferredAuthentications ${methods.join(",")}`,
    `  PubkeyAuthentication ${hasIdentity ? "yes" : "no"}`,
    "  IdentityAgent none",
    "  NumberOfPasswordPrompts 1",
  ];
}

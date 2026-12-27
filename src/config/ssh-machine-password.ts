import { asNullableRecord } from "@openclaw/normalization-core/record-coerce";
import { REDACTED_SENTINEL } from "./redact-sentinel.js";
import type { OpenClawConfig } from "./types.openclaw.js";

export function findSshMachineWithMovedPassword(params: {
  submitted: unknown;
  saved: OpenClawConfig;
  partial?: boolean;
}): string | undefined {
  const gateway = asNullableRecord(asNullableRecord(params.submitted)?.gateway);
  const machines = asNullableRecord(asNullableRecord(gateway?.nodes)?.ssh);
  return Object.entries(params.saved.gateway?.nodes?.ssh ?? {}).find(([name, saved]) => {
    const next = asNullableRecord(machines?.[name]);
    if (!next || saved.password === undefined) {
      return false;
    }
    const moved = (["host", "user", "port"] as const).some(
      (key) => next[key] !== undefined && next[key] !== saved[key],
    );
    const retained =
      next.password === undefined
        ? params.partial === true
        : next.password === REDACTED_SENTINEL ||
          asNullableRecord(next.password)?.id === REDACTED_SENTINEL;
    return moved && retained;
  })?.[0];
}

import { getAgentRunContext } from "../infra/agent-run-registry.js";
import type { NotificationRunFacts } from "./server-methods/shared-types.js";

/**
 * Reads the ending run's notification facts from its registry record, keyed by the runtime run
 * id. Callers read them before terminal cleanup or client-id remapping and carry them with the
 * chat terminal.
 */
export function captureNotificationRunFacts(runId: string): NotificationRunFacts | undefined {
  const run = getAgentRunContext(runId);
  if (!run) {
    return undefined;
  }
  return {
    automation: Boolean(run.cronRunsByJobId?.size) && !run.acceptedUserReply,
    ...(run.replyOrigin ? { replyOrigin: run.replyOrigin } : {}),
  };
}

/** A media-only reply ends with no text message; its attachment is still the run's answer. */
export function markMediaReply(
  facts: NotificationRunFacts | undefined,
  mediaOnly: boolean,
): NotificationRunFacts | undefined {
  return facts && mediaOnly ? { ...facts, replied: true } : facts;
}

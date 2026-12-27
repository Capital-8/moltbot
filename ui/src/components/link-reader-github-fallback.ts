import type { ControlUiLinkReaderDocument } from "../../../src/shared/control-ui-link-reader.js";
import { GatewayRequestError } from "../api/gateway-connect-errors.ts";
import type { ApplicationGatewaySnapshot } from "../app/gateway.ts";
import { retryControlUiImport } from "../app/stale-chunk-reload.ts";
import { t } from "../i18n/index.ts";
import { registerLinkReaderEnglish } from "../i18n/locales/en-link-reader.ts";
import { listen } from "../lib/reactive/listener.ts";
import { linkReaderErrorMessage } from "./link-reader-error.ts";
import type { readerTabMetadata } from "./link-reader-panel-view.ts";
import { linkReaderResponseMatchesTarget } from "./link-reader-response.ts";
import { linkReaderTargetKey, type LinkReaderTarget } from "./link-reader-target.ts";
import {
  readerScopes,
  readerIntents,
  type LinkReaderPanelToggleDetail,
} from "./panel-toggle-contract.ts";

registerLinkReaderEnglish();

function guidanceFor(error: unknown) {
  const reason = error instanceof GatewayRequestError ? error.message : "";
  return /^(Could not reach GitHub|GitHub request timed out|GitHub API rate limit exceeded|GitHub access denied|GitHub identity verification is rate limited|GitHub identity changed|The effective GitHub identity could not be verified)\b/.test(
    reason,
  )
    ? linkReaderErrorMessage(error)
    : /reconnect the (?:agent's )?GitHub identity/i.test(reason)
      ? t("linkReader.reconnectGitHub")
      : reason.includes("gateway.controlUi.github.token")
        ? t("linkReader.checkGitHubToken")
        : error instanceof GatewayRequestError && error.retryable
          ? t("linkReader.githubRetry")
          : undefined;
}

export const readyReaders = new Set<() => ReturnType<typeof readerTabMetadata>>();
export async function openGitHub(
  click: AbortController,
  request: CustomEvent<LinkReaderPanelToggleDetail>,
  target: LinkReaderTarget,
  snapshot: () => ApplicationGatewaySnapshot,
) {
  const { signal } = click;
  if (signal.aborted) {
    return;
  }
  const { client } = snapshot();
  if (!client) {
    click.abort("");
    return;
  }
  const { connectionGeneration, recoveryScope } = client;
  const { agentId, sessionKey } = request.detail;
  const anchor = request.detail.trigger!;
  const busy = anchor.animate(
    { boxShadow: "0 0 0 2px var(--accent)" },
    { delay: 120, duration: 0, fill: "forwards" },
  );
  listen(signal, "abort", () => busy.cancel(), { once: true });
  const current = () =>
    !signal.aborted &&
    snapshot().client === client &&
    snapshot().phase === "connected" &&
    client.connectionGeneration === connectionGeneration &&
    client.recoveryScope === recoveryScope &&
    Array.from(readerScopes).some((read) => {
      const dest = read();
      return dest?.agentId === agentId && dest?.sessionKey === sessionKey;
    }) &&
    anchor.isConnected;
  try {
    const cached = Array.from(readyReaders)
      .flatMap((read) => Array.from(read()))
      .find(
        (item) =>
          item.client === client &&
          item.agentId === agentId &&
          (item.sessionKey ?? "") === (sessionKey ?? "") &&
          linkReaderTargetKey(item.target) === linkReaderTargetKey(target),
      );
    const result =
      cached?.preview ??
      (await client.request<ControlUiLinkReaderDocument>(
        "github.detail",
        { url: target.href, agentId, section: "overview" },
        { signal },
      ));
    if (!current() || !result || !linkReaderResponseMatchesTarget(target, result.url)) {
      return click.abort("");
    }
    await retryControlUiImport(() => import("./link-reader-panel.tsx"), signal);
    if (!current()) {
      return click.abort("");
    }
    readerIntents.set(request.detail, (receiver) => {
      if (
        !current() ||
        receiver.client !== client ||
        receiver.agentId !== agentId ||
        receiver.sessionKey !== (sessionKey ?? "")
      ) {
        click.abort("");
        return undefined;
      }
      click.abort();
      return result;
    });
    if (window.dispatchEvent(request)) {
      click.abort("");
    }
  } catch (error) {
    click.abort(guidanceFor(error) ?? "");
  }
}

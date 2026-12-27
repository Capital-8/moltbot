import type { ControlUiLinkReaderDocument } from "../../../src/shared/control-ui-link-reader.js";
import { GatewayRequestError } from "../api/gateway-connect-errors.ts";
import type { GatewayBrowserClient } from "../api/gateway.ts";
import type { ApplicationGatewaySnapshot } from "../app/gateway.ts";
import { t } from "../i18n/index.ts";
import { registerLinkReaderEnglish } from "../i18n/locales/en-link-reader.ts";
import { showToast } from "../lib/toast.ts";
import { linkReaderErrorMessage } from "./link-reader-error.ts";
import type { readerTabMetadata } from "./link-reader-panel-view.ts";
import { linkReaderResponseMatchesTarget } from "./link-reader-response.ts";
import { linkReaderTargetKey, type LinkReaderTarget } from "./link-reader-target.ts";
import type { LinkReaderPanelToggleDetail } from "./panel-toggle-contract.ts";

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
        : undefined;
}

export const readyReaders = new Set<() => ReturnType<typeof readerTabMetadata>>();
export const overviews = new WeakMap<
  object,
  (client: GatewayBrowserClient, agentId?: string) => ControlUiLinkReaderDocument | undefined
>();

export async function openGitHub(
  click: AbortController,
  request: CustomEvent<LinkReaderPanelToggleDetail>,
  target: LinkReaderTarget,
  link: HTMLAnchorElement,
  snapshot: () => ApplicationGatewaySnapshot,
  path: EventTarget[],
  notice: HTMLElement,
) {
  const { signal } = click;
  if (signal.aborted) {
    return;
  }
  const owner = path.find(
    (node): node is HTMLElementTagNameMap["openclaw-link-reader-hovercard-provider"] =>
      node instanceof HTMLElement && node.localName === "openclaw-link-reader-hovercard-provider",
  );
  const { client } = snapshot();
  if (!client) {
    click.abort(notice);
    return;
  }
  const { connectionGeneration, recoveryScope } = client;
  const { agentId, sessionKey } = owner ?? {};
  const anchor = request.detail.trigger!;
  const busy = anchor.animate(
    { boxShadow: "0 0 0 2px var(--accent)" },
    { delay: 120, duration: 0, fill: "forwards" },
  );
  signal.addEventListener("abort", () => busy.cancel(), { once: true });
  const current = () =>
    !signal.aborted &&
    snapshot().client === client &&
    snapshot().phase === "connected" &&
    client.connectionGeneration === connectionGeneration &&
    client.recoveryScope === recoveryScope &&
    owner?.agentId === agentId &&
    owner?.sessionKey === sessionKey &&
    anchor.isConnected;
  link.textContent = t("linkReader.openExternal", { provider: "GitHub" });
  notice.textContent = t("linkReader.githubOpenBlocked");
  const fallback = (error?: unknown) => {
    if (signal.aborted) {
      return;
    }
    const guidance = guidanceFor(error);
    if (guidance) {
      const view = link.ownerDocument.defaultView;
      if (view && view !== window && !view.closed) {
        showToast({ severity: "info", message: guidance });
      } else {
        notice.append(" ", guidance);
      }
    }
    click.abort(notice);
  };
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
      return fallback();
    }
    overviews.set(request.detail, (receiver, agent) => {
      if (!current() || receiver !== client || agent !== agentId) {
        fallback();
        return undefined;
      }
      click.abort();
      return result;
    });
    if (window.dispatchEvent(request)) {
      fallback();
    }
  } catch (error) {
    fallback(error);
  }
}

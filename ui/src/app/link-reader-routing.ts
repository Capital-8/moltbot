import type { ControlUiLinkReaderDescriptor } from "../../../src/shared/control-ui-link-reader.js";
import { resolveLinkReaderTarget, EMPTY_LINK_READERS } from "../components/link-reader-target.ts";
import {
  readerClick,
  readerScopes,
  LINK_READER_PANEL_TOGGLE_EVENT,
  type LinkReaderPanelToggleDetail,
} from "../components/panel-toggle-contract.ts";
import { t } from "../i18n/index.ts";
import { canCallGatewayMethod } from "../lib/gateway-methods.ts";
import { shouldHandleNavigationClick } from "../lib/navigation-click.ts";
import { reserveExternalWindowForDeferredNavigation } from "../lib/open-external-url.ts";
import { listen } from "../lib/reactive/listener.ts";
import { showToast } from "../lib/toast.ts";
import type { ApplicationGatewaySnapshot } from "./gateway.ts";
import { retryControlUiImport } from "./stale-chunk-reload.ts";

const readerCatalogs = new WeakMap<
  NonNullable<ApplicationGatewaySnapshot["client"]>,
  {
    recoveryScope: string;
    hello: ApplicationGatewaySnapshot["hello"];
    capabilities: ApplicationGatewaySnapshot["pluginCapabilities"];
    readers: readonly ControlUiLinkReaderDescriptor[];
  }
>();

export function availableLinkReaders(
  snapshot: ApplicationGatewaySnapshot,
): readonly ControlUiLinkReaderDescriptor[] {
  const { client, hello, phase, pluginCapabilities: capabilities } = snapshot;
  if (!client || client.offlineRecoveryRetired) {
    return EMPTY_LINK_READERS;
  }
  const { recoveryScope } = client;
  const catalog = readerCatalogs.get(client);
  const previous = catalog?.recoveryScope === recoveryScope ? catalog : undefined;
  if (phase !== "connected") {
    return previous?.readers ?? EMPTY_LINK_READERS;
  }
  if (previous && previous.hello === hello && previous.capabilities === capabilities) {
    return previous.readers;
  }
  const retained: ControlUiLinkReaderDescriptor[] = [];
  for (const reader of capabilities?.controlUiLinkReaders ?? EMPTY_LINK_READERS) {
    const metadata = reader.linkReader;
    const { detailMethod } = metadata;
    if (
      !capabilities?.methods?.includes(detailMethod) ||
      !canCallGatewayMethod(snapshot, detailMethod, "operator.read", {
        requireAdvertisement: false,
      })
    ) {
      continue;
    }
    const prior = previous?.readers.find(
      (entry) => entry.pluginId === reader.pluginId && entry.id === reader.id,
    );
    if (prior) {
      const old = prior.linkReader;
      if (
        prior.label === reader.label &&
        prior.icon === reader.icon &&
        old.pathPattern === metadata.pathPattern &&
        old.detailMethod === detailMethod &&
        old.previewMethod === metadata.previewMethod &&
        old.imageMethod === metadata.imageMethod &&
        old.sessionScoped === metadata.sessionScoped &&
        old.progressive === metadata.progressive &&
        old.hosts.length === metadata.hosts.length &&
        old.hosts.every((host, index) => host === metadata.hosts[index])
      ) {
        retained.push(prior);
        continue;
      }
    }
    retained.push(reader);
  }
  readerCatalogs.set(client, { recoveryScope, hello, capabilities, readers: retained });
  return retained;
}

export function availableLinkPreviewReaders(
  snapshot: ApplicationGatewaySnapshot,
): readonly ControlUiLinkReaderDescriptor[] {
  return availableLinkReaders(snapshot).filter((reader) =>
    Boolean(
      reader.linkReader.previewMethod &&
      (snapshot.phase !== "connected" ||
        snapshot.pluginCapabilities?.methods?.includes(reader.linkReader.previewMethod)),
    ),
  );
}

export function startLinkReaderRouting(
  snapshot: () => ApplicationGatewaySnapshot,
  options: { shouldOpenExternally?: (hostname: string) => boolean } = {},
) {
  const handleClick = (event: MouseEvent) => {
    if (!shouldHandleNavigationClick(event)) {
      return;
    }
    const gateway = snapshot();
    const path = event.composedPath();
    const anchor = path.find(
      (element): element is HTMLAnchorElement => element instanceof HTMLAnchorElement,
    );
    if (!anchor) {
      return;
    }
    readerClick.pending?.abort();
    if (
      gateway.phase !== "connected" ||
      options.shouldOpenExternally?.(anchor.hostname) ||
      !path.some(
        (element) => element instanceof Element && element.localName === "openclaw-app-shell",
      ) ||
      anchor.matches("[download],[data-file-path],[data-link-reader-external]")
    ) {
      return;
    }
    const target = resolveLinkReaderTarget(anchor.href, availableLinkReaders(gateway));
    if (!target) {
      return;
    }
    const activation = event.isTrusted
      ? event instanceof PointerEvent && event.pointerType === "touch"
        ? "touch"
        : event.detail === 0
          ? "keyboard"
          : undefined
      : undefined;
    const request = new CustomEvent<LinkReaderPanelToggleDetail>(LINK_READER_PANEL_TOGGLE_EVENT, {
      cancelable: true,
      detail: {
        url: target.href,
        open: true,
        trigger: anchor,
        ...(activation ? { activation } : {}),
      },
    });
    if (target.reader.linkReader.detailMethod !== "github.detail" || !gateway.client) {
      if (!window.dispatchEvent(request)) {
        event.preventDefault();
      }
      return;
    }
    event.preventDefault();
    const click = new AbortController();
    readerClick.pending = click;
    const tab = reserveExternalWindowForDeferredNavigation()?.document;
    const link = (tab ?? document).createElement("a");
    link.href = target.href;
    link.textContent = t("linkReader.openExternal", { provider: "GitHub" });
    link.rel = "noreferrer";
    tab?.body.append(link);
    const timeout = window.setTimeout(() => click.abort(t("linkReader.githubRetry")), 8000);
    const settle = () => {
      window.clearTimeout(timeout);
      readerClick.pending = undefined;
      const reason: unknown = click.signal.reason;
      if (typeof reason !== "string") {
        tab?.defaultView?.close();
        return;
      }
      if (tab?.defaultView && !tab.defaultView.closed) {
        link.click();
        if (reason) {
          showToast({ severity: "info", message: reason });
        }
        return;
      }
      link.target = "_blank";
      link.dataset.linkReaderExternal = "";
      const notice = document.createElement("span");
      notice.append(t("linkReader.githubOpenBlocked"), " ", reason, " ", link);
      showToast({ severity: "info", message: notice, durationMs: null });
    };
    listen(click.signal, "abort", settle, { once: true });
    const scope = Array.from(readerScopes)
      .map((read) => read())
      .find(Boolean);
    if (!scope) {
      click.abort("");
      return;
    }
    Object.assign(request.detail, scope);
    void retryControlUiImport(
      () => import("../components/link-reader-github-fallback.ts"),
      click.signal,
    )
      .then(({ openGitHub }) => openGitHub(click, request, target, snapshot))
      .catch(() => click.abort(""));
  };
  const stop = listen(document, "click", handleClick);
  return {
    dispose: () => {
      readerClick.pending?.abort();
      stop();
    },
  };
}

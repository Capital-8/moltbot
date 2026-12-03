import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import type { Page } from "playwright";
import { expect, inject, it } from "vitest";
import { startControlUiBenchGatewayServer } from "../../../scripts/lib/control-ui-bench-gateway-server.ts";
// Prepare the file worker during collection, outside the suite setup deadline.
import "../../../src/test-utils/prepare-compiled-subprocesses.ts";
// Scenario probes use the action-timing owner's optional Window hook.
import "../../../scripts/lib/control-ui-engine-action-timing.ts";
import {
  filterInstalledDiscoverySkills,
  openInstalledDiscoverySkills,
} from "../../../scripts/lib/control-ui-engine-page-interactions.ts";
import { createEnginePageScenarios } from "../../../scripts/lib/control-ui-engine-page-scenarios.ts";
import { frames } from "../../../scripts/lib/control-ui-interaction-navigation.ts";
import {
  createScenarioFixture,
  installInteractionNavigationPreloadObserver,
  settleInteractionNavigationPreloads,
} from "../../../scripts/lib/control-ui-interaction-scenarios.ts";
import {
  finishControlUiPageObserver,
  installControlUiPageObserver,
  readControlUiPageObserver,
  resetControlUiPageObserver,
} from "../../../scripts/lib/control-ui-page-observer.ts";
import { waitForControlUiInitialRoster } from "../test-helpers/control-ui-e2e-readiness.ts";
import { installNativePluginMockGateway } from "../test-helpers/control-ui-plugin-e2e.ts";
import { createTeamScaleSidebarListOwner } from "../test-helpers/control-ui-sidebar-list-fixture.ts";
import { controlUiE2eBuiltModuleRequest } from "./control-ui-built-module.test-support.ts";
import {
  createControlUiE2eContextOptions,
  createControlUiE2eSuite,
  holdModuleResponse,
} from "./control-ui-e2e-suite.test-support.ts";

const requestLatencyMs = 100;
const suite = createControlUiE2eSuite({
  name: "First-visit route asset requests",
  startServer: async () => {
    const root = inject("controlUiE2eBuildRoot");
    if (!root) {
      throw new Error("Route request proof requires the shared production UI build");
    }
    const server = await startControlUiBenchGatewayServer(root, 0, requestLatencyMs);
    server.setTerminalEnabled(true);
    return server;
  },
});
// First visits must not regain the removed request wave or eager Markdown reader.
const readyWindowRequestLimits = {
  // The two Customize sidebar assets can settle before page readiness on Linux.
  skills: 30,
  // The three Settings sidebar assets can settle before page readiness on Linux.
  "skill-settings": 31,
  plugins: 56,
  // Both lazy Settings sidebar assets can also finish before plugin readiness.
  "plugin-settings": 61,
};
type Route = keyof typeof readyWindowRequestLimits;

async function startAssetTrace(page: Page, root: string, origin: string) {
  const dir = process.env.RENDERER_TRACE_DIR!;
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const events: object[] = [];
  const scripts = new Set<string>();
  const safeUrl = (value: string) => {
    if (!value) return "";
    try {
      const u = new URL(value);
      return u.origin === origin ? u.pathname : "[external]";
    } catch {
      return "[inline]";
    }
  };
  const thread = controlUiE2eBuiltModuleRequest(
    "ui/src/pages/chat/components/chat-thread-view.tsx",
    root,
  );
  cdp.on("Network.requestWillBeSent", (e) => {
    const asset = safeUrl(e.request.url);
    if (
      !asset.startsWith("/") ||
      (!asset.includes("/assets/") &&
        !["Script", "Font", "Image", "Stylesheet", "Document", "Manifest"].includes(e.type ?? ""))
    )
      return;
    const initiator = JSON.parse(
      JSON.stringify(e.initiator, (key, value) => {
        if (key !== "url" || typeof value !== "string") return value;
        const pathname = safeUrl(value);
        if (pathname.startsWith("/assets/") && pathname.endsWith(".js"))
          scripts.add(path.basename(pathname));
        return pathname;
      }),
    );
    events.push({
      asset,
      thread: thread.test(asset),
      document: safeUrl(e.documentURL),
      type: e.type,
      atEpochMs: e.wallTime * 1000,
      initiator,
    });
  });
  await cdp.send("Network.enable");
  await cdp.send("Debugger.enable");
  await cdp.send("Debugger.setAsyncCallStackDepth", { maxDepth: 16 });
  await page.addInitScript(() => {
    const links: object[] = [];
    Object.assign(window, { __rendererTraceLinks: links });
    const append = Element.prototype.append;
    Element.prototype.append = function (...nodes) {
      for (const node of nodes)
        if (
          this === document.head &&
          node instanceof HTMLLinkElement &&
          node.href &&
          new URL(node.href).origin === location.origin
        ) {
          links.push({
            asset: new URL(node.href).pathname,
            rel: node.rel,
            at: performance.now(),
            route: location.pathname,
            stack: new Error().stack,
          });
        }
      return append.apply(this, nodes);
    };
  });
  return async () => {
    const browser = await page
      .evaluate(() => ({
        timeOrigin: performance.timeOrigin,
        route: location.pathname,
        links: Reflect.get(window, "__rendererTraceLinks"),
        resources: performance
          .getEntriesByType("resource")
          .filter((e) => e.name.startsWith(location.origin + "/assets/"))
          .map((e) => ({
            asset: new URL(e.name).pathname,
            start: e.startTime,
            duration: e.duration,
            initiator: e instanceof PerformanceResourceTiming ? e.initiatorType : null,
          })),
      }))
      .catch(() => null);
    writeFileSync(
      path.join(dir, "requests.json"),
      JSON.stringify({ thread: thread.source, events, browser }),
    );
    for (const name of scripts) {
      try {
        const map = JSON.parse(readFileSync(path.join(root, "assets", name + ".map"), "utf8"));
        delete map.sourcesContent;
        writeFileSync(path.join(dir, name + ".map"), JSON.stringify(map));
      } catch {
        /* Not every asset ships a map. */
      }
    }
    console.info(
      "RENDERER_TRACE",
      JSON.stringify({
        assets: events.length,
        thread: thread.source,
        matched: events.filter((e) => Reflect.get(e, "thread")).length,
      }),
    );
    await cdp.detach();
  };
}

async function visit(page: Page, route: Route) {
  const scenario = createEnginePageScenarios(requestLatencyMs).find(
    ({ id }) => id === `page-${route}-visit`,
  );
  if (!scenario) {
    throw new Error(`Missing first-visit scenario for ${route}`);
  }
  // The shared production E2E server owns build identity, as for ordinary mock callers.
  const {
    serverBuildId: _serverBuildId,
    serverVersion: _serverVersion,
    ...fixture
  } = createScenarioFixture("", "", scenario);
  const sessions = createTeamScaleSidebarListOwner({
    rows: fixture.sessions,
    viewerProfileId: "interaction-viewer",
    now: 1_800_000_000_000,
    defaults: { model: "model-0", modelProvider: "example", contextTokens: 128_000 },
    owners: [],
  });
  const gateway = await installNativePluginMockGateway(
    page,
    { ...fixture, awaitInitialRoster: false },
    {
      nativeAssetLatencyMs: requestLatencyMs,
      afterInitScript: scenario.initScript,
      requestHandlers: {
        "sessions.list": (params) => {
          if (!isRecord(params)) {
            throw new Error("Expected sessions.list parameters");
          }
          return sessions.list(params).result;
        },
      },
    },
  );
  await page.addInitScript(installInteractionNavigationPreloadObserver);
  await installControlUiPageObserver(page);
  await page.goto(new URL(scenario.route, suite.server.baseUrl).href);
  await waitForControlUiInitialRoster(page);
  await scenario.prepare(page, gateway);
  await settleInteractionNavigationPreloads(page);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await frames(page);
  await resetControlUiPageObserver(page);
  const timing = await scenario.run(page, gateway);
  if (
    !timing ||
    typeof timing.visitStartedAtMs !== "number" ||
    typeof timing.visitReadyAtMs !== "number"
  ) {
    throw new Error(`Missing browser-local readiness timing for ${route}`);
  }
  if (route === "skill-settings") console.info("RENDERER_VISIT", JSON.stringify(timing));
  await finishControlUiPageObserver(page);
  return readControlUiPageObserver(
    page,
    timing.visitStartedAtMs,
    timing.visitReadyAtMs,
    timing.visitStartedAtMs,
  );
}

suite.define(() => {
  it.each(["skills", "skill-settings", "plugins", "plugin-settings"] as const)(
    "bounds %s ready-window asset requests at 100 ms from a settled New Session",
    (route) =>
      suite.withPage(createControlUiE2eContextOptions(), async ({ page }) => {
        const reader = controlUiE2eBuiltModuleRequest("ui/src/pages/skills/skill-detail.tsx");
        const requests: string[] = [];
        page.on("request", (request) => requests.push(request.url()));
        const requested = (chunk: RegExp) => requests.some((url) => chunk.test(url));

        const finishTrace =
          route === "skill-settings"
            ? await startAssetTrace(
                page,
                inject("controlUiE2eBuildRoot")!,
                new URL(suite.server.baseUrl).origin,
              )
            : undefined;
        try {
          const observation = await visit(page, route);
          if (route === "plugins") {
            const tooltip = controlUiE2eBuiltModuleRequest("ui/src/components/solid/tooltip.tsx");
            expect(requested(tooltip), "Audit tooltip presentation loads only on reveal").toBe(
              false,
            );
          }
          if (route === "skill-settings") {
            const thread = controlUiE2eBuiltModuleRequest(
              "ui/src/pages/chat/components/chat-thread-view.tsx",
            );
            expect(requested(thread), "Skill settings loaded the chat transcript renderer").toBe(
              false,
            );
          }
          const readyAssets = observation.assets.filter((asset) => asset.completedByReady);
          expect(readyAssets.length).toBeGreaterThan(0);
          expect
            .soft(readyAssets.length, readyAssets.map((asset) => asset.name).join("\n"))
            .toBeLessThanOrEqual(readyWindowRequestLimits[route]);

          if (route === "skills" || route === "skill-settings") {
            expect(requested(reader)).toBe(false);
          }
          if (route === "skills") {
            await openInstalledDiscoverySkills(page);
            await filterInstalledDiscoverySkills(page);
            expect(
              requested(reader),
              "Opening the installed list still does not load its reader",
            ).toBe(false);
            await page.locator(".skill-discovery input[type=search]").fill("");
            await page.waitForFunction(() =>
              document.querySelector('.skill-discovery [aria-setsize="1000"]'),
            );
            expect(requested(reader)).toBe(false);
            const held = await holdModuleResponse(page, reader);
            try {
              await page
                .getByRole("link", { name: "Open Data skill 0999 details", exact: true })
                .click();
              await held.request;
              expect(held.requests()).toBeGreaterThan(0);
              const title = page.getByRole("heading", {
                level: 1,
                name: "Data skill 0999",
                exact: true,
              });
              await page.locator('.skill-page[aria-busy="true"]').waitFor({ state: "visible" });
              expect(await title.count()).toBe(0);
              held.release();
              await title.waitFor({ state: "visible" });
              expect(new URL(page.url()).pathname).toBe("/skills/installed/data-skill-0999");
              await page
                .locator(".skill-page")
                .getByRole("heading", { name: "Data skill 0999 instructions", exact: true })
                .waitFor();
            } finally {
              held.release();
            }
          }
        } finally {
          await finishTrace?.();
        }
      }),
  );
});

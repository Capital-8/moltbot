import type { ActivityUsageResult } from "../../../../src/shared/usage-types.js";
import type { GatewayBrowserClient } from "../../api/gateway.ts";
import type { ApplicationGatewayStore } from "../../app/context.ts";
import { listen } from "../../lib/reactive/listener.ts";
import { buildSessionUsageDateParams, requestSessionUsage } from "../../lib/sessions/usage.ts";
import { resolveUsagePublication } from "../usage/cache-status.ts";
import { findPersonUsage, type PersonUsageReport } from "./person-usage.ts";

const INCOMPLETE_POLL_LIMIT = 3;
const INCOMPLETE_POLL_BASE_MS = 5_000;
const PUBLICATION_REFRESH_MIN_GAP_MS = 1_500;

export type PersonUsageSnapshot =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; report: PersonUsageReport; updating: boolean };

export type PersonUsageOwner = {
  read: () => PersonUsageSnapshot;
  subscribe: (listener: () => void) => () => void;
  retry: () => void;
  dispose: () => void;
};

export function createPersonUsageOwner(params: {
  client: GatewayBrowserClient;
  personId: string;
  dates: readonly string[];
  gateway: Pick<ApplicationGatewayStore, "snapshot" | "subscribe">;
  publicationMinGapMs?: number;
}): PersonUsageOwner {
  const {
    client,
    personId,
    dates,
    gateway,
    publicationMinGapMs = PUBLICATION_REFRESH_MIN_GAP_MS,
  } = params;
  const listeners = new Set<() => void>();
  let state: PersonUsageSnapshot = { status: "loading" };
  let disposed = false;
  let inFlight = false;
  let requestToken = 0;
  let pollAttempts = 0;
  let pollTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  let publicationTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  let lastPublicationLoadAt = 0;
  let deferredRefresh = false;
  let awaitingCreator = false;
  let triedOverviewFallback = false;
  const initialPublication = resolveUsagePublication(gateway.snapshot.usagePublications);
  let lastCommittedAt = initialPublication.committedAt;
  let lastFailedAt = Math.max(
    0,
    ...initialPublication.failures.map((failure) => failure.usageUpdatedAt),
  );

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const clearTimer = () => {
    if (pollTimer !== undefined) {
      globalThis.clearTimeout(pollTimer);
      pollTimer = undefined;
    }
    if (publicationTimer !== undefined) {
      globalThis.clearTimeout(publicationTimer);
      publicationTimer = undefined;
    }
  };

  const isVisible = () => typeof document === "undefined" || document.visibilityState === "visible";

  const schedulePublicationRefresh = () => {
    if (disposed || inFlight || !isVisible()) {
      deferredRefresh = true;
      return;
    }
    const elapsed = lastPublicationLoadAt > 0 ? Date.now() - lastPublicationLoadAt : Infinity;
    if (elapsed >= publicationMinGapMs) {
      lastPublicationLoadAt = Date.now();
      void load();
      return;
    }
    if (publicationTimer !== undefined) {
      return;
    }
    publicationTimer = globalThis.setTimeout(() => {
      publicationTimer = undefined;
      if (disposed || inFlight) {
        return;
      }
      if (!isVisible()) {
        deferredRefresh = true;
        return;
      }
      lastPublicationLoadAt = Date.now();
      void load();
    }, publicationMinGapMs - elapsed);
  };

  const needsRefresh = () =>
    (state.status === "ready" && state.report.incomplete) || awaitingCreator;

  const schedulePoll = () => {
    clearTimer();
    if (disposed || !needsRefresh() || pollAttempts >= INCOMPLETE_POLL_LIMIT) {
      return;
    }
    if (!isVisible()) {
      deferredRefresh = true;
      return;
    }
    const delay = INCOMPLETE_POLL_BASE_MS * 2 ** pollAttempts;
    pollAttempts += 1;
    pollTimer = globalThis.setTimeout(() => {
      pollTimer = undefined;
      if (disposed || !needsRefresh()) {
        return;
      }
      if (!isVisible()) {
        deferredRefresh = true;
        return;
      }
      void load();
    }, delay);
  };

  const load = async () => {
    if (disposed) {
      return;
    }
    clearTimer();
    deferredRefresh = false;
    inFlight = true;
    const token = ++requestToken;
    const currentPublication = resolveUsagePublication(gateway.snapshot.usagePublications);
    lastCommittedAt = Math.max(lastCommittedAt, currentPublication.committedAt);
    lastFailedAt = Math.max(
      lastFailedAt,
      ...currentPublication.failures.map((failure) => failure.usageUpdatedAt),
    );
    try {
      const creatorKey = JSON.stringify(["profile", personId]);
      const startDate = dates[0]!;
      const endDate = dates.at(-1)!;
      const result = await client.request<ActivityUsageResult>("sessions.usage", {
        projection: "activity",
        creatorKey,
        agentScope: "all",
        groupBy: "instance",
        startDate,
        endDate,
        ...buildSessionUsageDateParams("local"),
      });
      if (disposed || token !== requestToken) {
        return;
      }
      let parsed = findPersonUsage(result, personId, dates);
      if (
        !triedOverviewFallback &&
        state.status !== "ready" &&
        (!parsed || (parsed.incomplete && !parsed.creator))
      ) {
        triedOverviewFallback = true;
        const retry = await requestSessionUsage(
          client,
          {
            startDate,
            endDate,
            scope: "instance",
            timeZone: "local",
            creatorKey,
          },
          { projection: "overview", limit: 1 },
        );
        if (disposed || token !== requestToken) {
          return;
        }
        parsed = findPersonUsage(retry, personId, dates);
      }
      inFlight = false;
      if (!parsed) {
        if (deferredRefresh) {
          schedulePublicationRefresh();
          return;
        }
        awaitingCreator = false;
        if (state.status === "ready") {
          state = { status: "ready", report: state.report, updating: false };
        } else {
          state = { status: "error" };
        }
        notify();
        return;
      }
      if (!parsed.incomplete) {
        pollAttempts = 0;
        if (deferredRefresh) {
          awaitingCreator = false;
          state = { status: "ready", report: parsed, updating: true };
          notify();
          schedulePublicationRefresh();
          return;
        }
        deferredRefresh = false;
        awaitingCreator = false;
        state = { status: "ready", report: parsed, updating: false };
        notify();
        return;
      }
      const canContinue = deferredRefresh || pollAttempts < INCOMPLETE_POLL_LIMIT;
      if (!parsed.creator) {
        if (state.status === "ready") {
          awaitingCreator = false;
          state = {
            status: "ready",
            report: { creator: state.report.creator, incomplete: true },
            updating: canContinue,
          };
          notify();
        } else if (canContinue) {
          awaitingCreator = true;
          if (state.status !== "loading") {
            state = { status: "loading" };
            notify();
          }
        } else {
          awaitingCreator = true;
          state = { status: "error" };
          notify();
          return;
        }
      } else {
        awaitingCreator = false;
        state = { status: "ready", report: parsed, updating: canContinue };
        notify();
      }
      if (deferredRefresh) {
        schedulePublicationRefresh();
      } else if (canContinue) {
        schedulePoll();
      }
    } catch {
      if (disposed || token !== requestToken) {
        return;
      }
      inFlight = false;
      if (deferredRefresh) {
        schedulePublicationRefresh();
        return;
      }
      awaitingCreator = false;
      if (state.status === "ready") {
        state = { status: "ready", report: state.report, updating: false };
      } else {
        state = { status: "error" };
      }
      notify();
    }
  };

  const stopGateway = gateway.subscribe((snapshot) => {
    if (disposed) {
      return;
    }
    const publication = resolveUsagePublication(snapshot.usagePublications);
    const committed = publication.committedAt > lastCommittedAt;
    const failedAt = Math.max(0, ...publication.failures.map((failure) => failure.usageUpdatedAt));
    const failed = failedAt > lastFailedAt;
    if (committed) {
      lastCommittedAt = publication.committedAt;
    }
    if (failed) {
      lastFailedAt = failedAt;
    }
    if (!needsRefresh()) {
      if (committed && inFlight) {
        deferredRefresh = true;
      }
      return;
    }
    if (committed) {
      pollAttempts = 0;
      clearTimer();
      if (state.status === "ready" && !state.updating) {
        state = { status: "ready", report: state.report, updating: true };
        notify();
      } else if (state.status === "error" && awaitingCreator) {
        state = { status: "loading" };
        notify();
      }
      schedulePublicationRefresh();
    } else if (failed) {
      clearTimer();
      deferredRefresh = false;
      if (awaitingCreator) {
        if (state.status !== "error") {
          state = { status: "error" };
          notify();
        }
      } else if (state.status === "ready" && state.updating) {
        state = { status: "ready", report: state.report, updating: false };
        notify();
      }
    }
  });

  const stopVisibility =
    typeof document === "undefined"
      ? undefined
      : listen(document, "visibilitychange", () => {
          if (disposed || !isVisible() || !deferredRefresh || inFlight) {
            return;
          }
          schedulePublicationRefresh();
        });

  void load();

  return {
    read: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    retry: () => {
      if (disposed) {
        return;
      }
      clearTimer();
      pollAttempts = 0;
      deferredRefresh = false;
      awaitingCreator = false;
      triedOverviewFallback = false;
      state =
        state.status === "ready"
          ? { status: "ready", report: state.report, updating: true }
          : { status: "loading" };
      notify();
      void load();
    },
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      requestToken += 1;
      clearTimer();
      stopGateway();
      stopVisibility?.();
      listeners.clear();
    },
  };
}

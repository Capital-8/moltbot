import type { AgentHarnessAttemptParamsV2 } from "openclaw/plugin-sdk/agent-harness-runtime";
import { resetGlobalHookRunner } from "openclaw/plugin-sdk/hook-runtime";
import { runInHarnessToolAuthorityForTest } from "openclaw/plugin-sdk/plugin-test-runtime";
import { resolveStorePath } from "openclaw/plugin-sdk/session-store-runtime";
import { createOpenClawTestState, type OpenClawTestState } from "openclaw/plugin-sdk/test-state";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { upsertSessionEntryCore } from "../../../src/config/sessions/session-accessor.js";
import { replaceTranscriptEvents } from "../../../src/config/sessions/session-accessor.sqlite-transcript-write.test-support.js";
import { runAcpHarnessAttempt } from "./harness-attempt.js";
import type { CompleteAcpRuntime } from "./runtime-proxy.js";

const streamMock = vi.hoisted(() => ({ consume: vi.fn() }));
vi.mock("openclaw/plugin-sdk/acp-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("openclaw/plugin-sdk/acp-runtime")>()),
  consumeAcpTurnStream: streamMock.consume,
}));
const transcriptMock = vi.hoisted(() => ({ appendStrict: vi.fn() }));
vi.mock("openclaw/plugin-sdk/session-transcript-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("openclaw/plugin-sdk/session-transcript-runtime")>()),
  appendSessionTranscriptMessageByIdentityStrict: transcriptMock.appendStrict,
}));

const INTERRUPTED_REQUEST = "u1:acp:interrupted";

let state: OpenClawTestState;
beforeEach(async () => {
  state = await createOpenClawTestState({ prefix: "acpx-replay-", applyEnv: true });
  resetGlobalHookRunner();
  streamMock.consume
    .mockReset()
    .mockResolvedValue({ sawOutput: true, terminalStatus: "completed" });
  transcriptMock.appendStrict.mockReset().mockImplementation(async (params: never) => ({
    kind: "result" as const,
    result: { message: (params as { message: unknown }).message, anchor: { entryId: "a1" } },
  }));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await state.cleanup();
});

let clock = 0;
function input(id: string, parentId: string | null, content: string, runId: string) {
  clock += 1;
  return {
    type: "message",
    id,
    parentId,
    timestamp: new Date(clock).toISOString(),
    message: { role: "user", content, timestamp: clock, idempotencyKey: `${runId}:user` },
  };
}

function steer(id: string, parentId: string, content: string, targetRunId: string) {
  const entry = input(id, parentId, content, `${id}-run`);
  return { ...entry, message: { ...entry.message, __openclaw: { steerTargetRunId: targetRunId } } };
}

function reply(id: string, parentId: string, text: string, idempotencyKey: string) {
  clock += 1;
  return {
    type: "message",
    id,
    parentId,
    timestamp: new Date(clock).toISOString(),
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
      api: "acp",
      provider: "acpx",
      model: "test-model",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      stopReason: "stop",
      timestamp: clock,
      idempotencyKey,
    },
  };
}

function compaction(id: string, parentId: string, firstKeptEntryId: string) {
  clock += 1;
  return {
    type: "compaction",
    id,
    parentId,
    timestamp: new Date(clock).toISOString(),
    summary: "SUMMARY of earlier context",
    firstKeptEntryId,
    tokensBefore: 100,
  };
}

async function resumeAfterInterruptedRequest(events: object[]) {
  const agentId = "agent-1";
  const sessionId = `replay-${clock}`;
  const scope = {
    agentId,
    sessionId,
    sessionKey: `agent:agent-1:${sessionId}`,
    storePath: resolveStorePath(undefined, { agentId }),
  };
  await upsertSessionEntryCore(scope, { sessionId, updatedAt: 1 });
  await replaceTranscriptEvents(scope, [
    { type: "session", id: sessionId, version: 3, cwd: state.workspaceDir },
    ...events,
  ] as never);
  const current = events.at(-1) as { id: string };
  const runtime = {
    advertisesHttpMcp: vi.fn(async () => false),
    getCapabilities: vi.fn(async () => ({ controls: [], steer: true })),
    getStatus: vi.fn(async () => ({
      models: { currentModelId: "test-model" },
      lastRequestId: INTERRUPTED_REQUEST,
    })),
    setModel: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    shutdown: vi.fn(async () => {}),
    ensureSession: vi.fn(async () => ({
      sessionKey: "native-1",
      runtimeSessionName: "native-1",
      backend: "acpx",
    })),
  } as unknown as CompleteAcpRuntime;
  let persisted = false;
  const attempt = {
    agentId,
    config: {},
    hostCapabilities: {
      assertActive: () => {},
      requestApproval: vi.fn(),
      waitForApproval: vi.fn(),
    },
    model: { api: "acp", id: "test-model", contextWindow: 128_000 },
    modelId: "test-model",
    prompt: "CURRENT question",
    provider: "acpx",
    runId: "run-current",
    sessionFile: "session.json",
    sessionId,
    sessionKey: scope.sessionKey,
    timeoutMs: 5_000,
    userTurnTranscriptRecorder: {
      hasPersisted: () => persisted,
      isBlocked: () => false,
      getAdmissionReceipt: () => ({ entryId: current.id }),
      persistApproved: vi.fn(async () => {
        persisted = true;
      }),
      markSentToProvider: vi.fn(),
    },
    workspaceDir: state.workspaceDir,
  } as unknown as AgentHarnessAttemptParamsV2;
  await runInHarnessToolAuthorityForTest(attempt, "acpx", async (prepared) =>
    runAcpHarnessAttempt({
      input: prepared as AgentHarnessAttemptParamsV2,
      runtime,
      agent: "fixture",
      harnessId: "acp-fixture",
      label: "Fixture ACP",
      command: ["fixture"],
      generationSignal: new AbortController().signal,
    }),
  );
  const text: string = streamMock.consume.mock.calls.at(-1)?.[0]?.turn?.text ?? "";
  return (marker: string) => text.split(marker).length - 1;
}

it("does not resend steers the interrupted request received", async () => {
  const count = await resumeAfterInterruptedRequest([
    input("u1", null, "ORIGINAL review the change", "run-0"),
    reply("a1", "u1", "PARTIAL looking", `${INTERRUPTED_REQUEST}:acp:tool:t1:call`),
    steer("u2", "a1", "STEER also check the tests", "run-0"),
    input("u3", "u2", "MISSED-BEFORE queued note", "run-3"),
    input("u5", "u3", "MISSED-AFTER later note", "run-5"),
    input("u6", "u5", "CURRENT question", "run-current"),
  ]);
  expect(count("STEER")).toBe(0);
  expect(count("ORIGINAL")).toBe(0);
  expect(count("MISSED-BEFORE")).toBe(1);
  expect(count("MISSED-AFTER")).toBe(1);
  expect(count("CURRENT")).toBe(1);
});

it("keeps the compaction cut when the received steer was its first kept entry", async () => {
  const count = await resumeAfterInterruptedRequest([
    input("u1", null, "ORIGINAL review the change", "run-0"),
    steer("u2", "u1", "STEER also check the tests", "run-0"),
    input("u3", "u2", "MISSED-BEFORE queued note", "run-3"),
    compaction("c4", "u3", "u2"),
    input("u5", "c4", "MISSED-AFTER later note", "run-5"),
    input("u6", "u5", "CURRENT question", "run-current"),
  ]);
  expect(count("STEER")).toBe(0);
  expect(count("ORIGINAL")).toBe(0);
  expect(count("SUMMARY")).toBe(1);
  expect(count("MISSED-BEFORE")).toBe(1);
  expect(count("MISSED-AFTER")).toBe(1);
  expect(count("CURRENT")).toBe(1);
});

it("replays steers another turn or agent received", async () => {
  const count = await resumeAfterInterruptedRequest([
    input("u1", null, "ORIGINAL review the change", "run-0"),
    reply("a1", "u1", "FALLBACK answered", "run-0:fallback:assistant"),
    steer("u2", "a1", "STEER-FALLBACK sent to the fallback", "run-0"),
    input("u3", "u2", "OTHER-TURN on another agent", "run-3"),
    steer("u4", "u3", "STEER-OTHER sent to that turn", "run-3"),
    input("u6", "u4", "CURRENT question", "run-current"),
  ]);
  expect(count("FALLBACK answered")).toBe(1);
  expect(count("STEER-FALLBACK")).toBe(1);
  expect(count("OTHER-TURN")).toBe(1);
  expect(count("STEER-OTHER")).toBe(1);
  expect(count("CURRENT")).toBe(1);
});

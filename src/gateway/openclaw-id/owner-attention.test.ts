import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PENDING_REDEMPTION_TTL_SECONDS } from "../../../packages/openclaw-id-protocol/src/index.js";
import type { StoredClaw } from "./claw-store.js";
import { fullClaw, id, NOW } from "./claw-store.test-support.js";
import { createOwnerAttentionAlerts, listOwnerAttention } from "./owner-attention.js";

// One member with a browser request, one pending member invite and one pending node invite.
function claw(): StoredClaw {
  const full = fullClaw("x");
  const [memberId] = Object.keys(full.authority!.members);
  const invite = full.authority!.invites[id(0)]!;
  return {
    ...full,
    authority: {
      ...full.authority!,
      members: { [memberId!]: full.authority!.members[memberId!]! },
      invites: { [id(0)]: invite },
      node_invites: {
        [id(9)]: {
          cap: { ...invite.cap, invite_id: id(9), label: "Studio Mac" },
          proof_key: invite.proof_key,
          status: "pending",
          pending: {
            peer_key: "iroh:" + "9".repeat(64),
            requested_at: NOW,
            description: { display_name: "Studio", platform: "macos", commands: [], caps: [] },
          },
          created_by: invite.created_by,
        },
      },
    },
    invite_reports: {
      [id(0)]: { ...full.invite_reports![id(0)]!, display_name: "Bob", email: "bob@example.test" },
    },
    member_browser_requests: {
      [memberId!]: {
        ...full.member_browser_requests![memberId!]!,
        notice: { ...full.member_browser_requests![memberId!]!.notice!, label: "Safari on iOS" },
      },
    },
  };
}

function withRecoveryUse(record: StoredClaw, seq: number): StoredClaw {
  return {
    ...record,
    member_recovery_uses: [
      ...(record.member_recovery_uses ?? []),
      {
        seq,
        accountId: "member",
        memberName: "Josh",
        deviceLabel: "Firefox on Linux",
        peerKey: `iroh:${String(seq).repeat(64).slice(0, 64)}`,
        peerFp: "fp:" + "0".repeat(64),
        usedAt: NOW,
      },
    ],
  };
}

describe("OpenClaw ID owner attention", () => {
  it("lists the owner Inbox's request and recovery rows while they are pending", () => {
    const record = withRecoveryUse(claw(), 7);
    expect(
      listOwnerAttention(record, NOW).map((item) => [
        item.kind,
        "name" in item ? item.name : undefined,
      ]),
    ).toEqual([
      ["browser-request", undefined],
      ["member-join", "Bob"],
      ["node-join", "Studio Mac"],
      ["recovery-use", undefined],
    ]);
    expect(
      listOwnerAttention(record, NOW).find((item) => item.kind === "browser-request"),
    ).toMatchObject({ browser: "Safari on iOS" });
    // Browser requests lapse at their expiry, join requests after the pending window.
    expect(listOwnerAttention(record, NOW + 1800).map((item) => item.kind)).toEqual([
      "member-join",
      "node-join",
      "recovery-use",
    ]);
    expect(
      listOwnerAttention(record, NOW + PENDING_REDEMPTION_TTL_SECONDS).map((item) => item.kind),
    ).toEqual(["recovery-use"]);
    expect(listOwnerAttention(undefined, NOW)).toEqual([]);
  });

  function alertsOver(initial: StoredClaw | undefined) {
    const state = { record: initial, enabled: true };
    const onAttention = vi.fn();
    const attention = createOwnerAttentionAlerts({
      onAttention,
      enabled: () => state.enabled,
      record: () => state.record,
      memberProfiles: async (ids) =>
        Object.fromEntries(
          ids.map((accountId) => [accountId, { displayName: "Josh", email: null }]),
        ),
      warn: () => {},
    });
    return { state, onAttention, attention };
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW * 1000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("raises each new row once and never the rows present at load, across a restart", () => {
    const { state, onAttention, attention } = alertsOver(claw());
    // Nothing is raised before the record loads.
    attention.observe();
    attention.baseline();
    attention.observe();
    expect(onAttention).not.toHaveBeenCalled();

    const used = withRecoveryUse(state.record!, 2);
    state.record = used;
    attention.observe();
    attention.observe();
    // An unloaded record (an uncertain write) forgets nothing.
    state.record = undefined;
    attention.observe();
    state.record = used;
    attention.observe();
    expect(onAttention.mock.calls.map(([item]) => item)).toEqual([
      expect.objectContaining({
        kind: "recovery-use",
        memberName: "Josh",
        deviceLabel: "Firefox on Linux",
      }),
    ]);

    // A restarted Gateway loads every row the earlier run already raised.
    const restarted = alertsOver(used);
    restarted.attention.baseline();
    restarted.attention.observe();
    expect(restarted.onAttention).not.toHaveBeenCalled();
    restarted.state.record = withRecoveryUse(used, 3);
    restarted.attention.observe();
    expect(restarted.onAttention).toHaveBeenCalledOnce();
  });

  it("raises a key row once per reason, for refused keys and superseded bindings", () => {
    const { onAttention, attention } = alertsOver(claw());
    const refused = { state: "keys_refused", key: "gateway", reason: "key_mismatch" } as const;
    attention.observeStatus(refused);
    attention.observeStatus(refused);
    attention.observeStatus({ state: "off" });
    const superseded = {
      state: "failed",
      code: "binding_superseded",
      message: "newer keys",
      retryable: false,
    } as const;
    attention.observePublication(superseded);
    attention.observePublication(superseded);
    expect(onAttention.mock.calls.map(([item]) => item.reason)).toEqual([
      "key_mismatch",
      "binding_superseded",
    ]);
    // Keys stay current until OpenClaw ID is off.
    const [, isCurrent] = onAttention.mock.calls[0]!;
    expect(isCurrent()).toBe(true);
  });

  it("stops being current once its row is no longer listed or OpenClaw ID is off", async () => {
    const { state, onAttention, attention } = alertsOver(undefined);
    attention.baseline();
    state.record = claw();
    attention.observe();
    await vi.waitFor(() => expect(onAttention).toHaveBeenCalledTimes(3));
    const browser = onAttention.mock.calls.find(([item]) => item.kind === "browser-request")!;
    // A browser request is named from the member's current profile.
    expect(browser[0]).toMatchObject({ name: "Josh", email: null, browser: "Safari on iOS" });
    expect(browser[1]()).toBe(true);
    vi.setSystemTime((NOW + 1800) * 1000);
    expect(browser[1]()).toBe(false);
    vi.setSystemTime(NOW * 1000);
    state.enabled = false;
    expect(browser[1]()).toBe(false);
  });
});

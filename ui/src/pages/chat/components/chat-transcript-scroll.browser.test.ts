import { expectDefined } from "@openclaw/normalization-core";
import { afterEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import "../../../styles.css";
import "../../../styles/chat.ts";
import { makeChatHost } from "../chat-host.test-support.ts";
import {
  handleChatScroll,
  handleChatScrollTakeover,
  saveChatSessionScrollPosition,
  scheduleChatScroll,
} from "../scroll.ts";
import { TranscriptTestHost, renderReadyRows } from "../test-helpers/chat-transcript-native.tsx";
import { createChatTranscript } from "./chat-transcript-controller.ts";
import type { TranscriptRow } from "./chat-transcript-layout.ts";
import type { ChatSessionScrollPosition } from "./chat-transcript-scroll-events.ts";

const PANE = "scroll-browser";
const SESSION = "agent:main:scroll";

class ScrollFixture extends TranscriptTestHost {
  readonly policy = makeChatHost({ chatHasAutoScrolled: true });
  readonly thread = document.createElement("div");
  readonly rows = new Map<string, HTMLElement>();
  private readonly viewport = document.createElement("div");
  private readonly content = document.createElement("div");
  override readonly transcript = createChatTranscript(() => PANE, {
    canFollowEnd: () => !this.policy.chatFollowLocked,
    onReaderScroll: (towardEnd) => handleChatScrollTakeover(this.policy, towardEnd),
    onNativeScroll: (event) => handleChatScroll(this.policy, event),
  });

  constructor() {
    super();
    this.viewport.className = "chat-thread-viewport";
    this.viewport.style.cssText = "height: 400px; flex: none; padding: 0";
    this.thread.className = "chat-thread";
    this.thread.tabIndex = 0;
    this.content.className = "chat-thread-content";
    this.thread.append(this.content);
    this.viewport.append(this.thread);
    this.policy.chatScrollElement = () => this.thread;
    this.policy.chatScrollToEnd = (options) => this.transcript.scrollToEnd(options);
    this.policy.chatIsProgrammaticScroll = () => this.transcript.isProgrammaticScroll;
  }

  add(keys: string[], height = 100, first = false): void {
    const added = keys.map((key): [string, HTMLElement] => {
      const element = document.createElement("div");
      element.style.height = `${height}px`;
      element.textContent = key;
      return [key, element];
    });
    const entries = first ? [...added, ...this.rows] : [...this.rows, ...added];
    this.rows.clear();
    entries.forEach(([key, element]) => this.rows.set(key, element));
  }

  resize(height: number): void {
    this.viewport.style.height = `${height}px`;
  }

  override renderTranscript = () => {
    const rows = Array.from(this.rows, ([key, content]): TranscriptRow => ({
      kind: "content",
      key,
      content,
    }));
    const list = this.transcript.renderSession(SESSION, (session) =>
      renderReadyRows(session, rows),
    );
    if (list.parentElement !== this.content) {
      this.content.replaceChildren(list);
    }
    return this.viewport;
  };
}
customElements.define("test-transcript-scroll", ScrollFixture);

const keys = (count: number, prefix = "row") =>
  Array.from({ length: count }, (_, index) => `${prefix}-${index}`);

const frame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

async function frames(count: number) {
  for (let index = 0; index < count; index++) {
    await frame();
  }
}

let fixture: ScrollFixture | undefined;
afterEach(() => {
  fixture?.remove();
  fixture = undefined;
});

async function mount(
  saved: ChatSessionScrollPosition = { scrollTop: 0, anchorToEnd: true },
  count = 60,
) {
  await page.viewport(1000, 800);
  saveChatSessionScrollPosition(PANE, SESSION, saved);
  const host = new ScrollFixture();
  fixture = host;
  host.style.cssText = "display: block; width: 800px";
  host.add(keys(count));
  document.body.append(host);
  await host.settleUpdates();
  await frames(20);
  const { thread } = host;
  const distance = () => thread.scrollHeight - thread.clientHeight - thread.scrollTop;
  const top = (key: string) =>
    expectDefined(host.rows.get(key), key).getBoundingClientRect().top -
    thread.getBoundingClientRect().top;
  const visible = () =>
    expectDefined(
      [...host.rows].find(
        ([key, element]) => element.isConnected && top(key) >= 0 && top(key) < thread.clientHeight,
      ),
      "visible row",
    )[0];
  const wheel = async (deltaY: number, steps = 1) => {
    for (let step = 0; step < steps; step++) {
      thread.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }));
      thread.scrollBy(0, deltaY);
      await frame();
    }
  };
  const largestMove = async (key: string, change: () => void) => {
    const before = top(key);
    let largest = 0;
    change();
    host.requestRender();
    for (let index = 0; index < 30; index++) {
      await frame();
      largest = Math.max(largest, Math.abs(top(key) - before));
    }
    return largest;
  };
  return { host, thread, distance, top, visible, wheel, largestMove };
}

const height = (host: ScrollFixture, key: string, value: number) => {
  expectDefined(host.rows.get(key), key).style.height = `${value}px`;
};

it("opens at the end and fills the screen", async () => {
  const { host, thread, distance, top } = await mount();
  expect(distance()).toBe(0);
  expect(top("row-59")).toBeCloseTo(300, 0);
  const mounted = [...host.rows.values()].filter((element) => element.isConnected).length;
  expect(mounted * 100).toBeGreaterThanOrEqual(thread.clientHeight);
  expect(mounted).toBeLessThan(60);
});

it("reopens a chat at the message that was being read", async () => {
  const { top } = await mount({
    scrollTop: 1000,
    anchorToEnd: false,
    rowKey: "row-20",
    rowTop: -30,
  });
  expect(top("row-20")).toBeCloseTo(-30, 0);
});

it.each([
  ["older messages load", (host: ScrollFixture) => host.add(keys(40, "older"), 130, true)],
  ["a message arrives", (host: ScrollFixture) => host.add(["newest"], 300)],
  ["a row above grows", (host: ScrollFixture) => height(host, "row-51", 420)],
  ["a row above shrinks", (host: ScrollFixture) => height(host, "row-51", 20)],
  ["the reply below grows", (host: ScrollFixture) => height(host, "row-59", 900)],
  ["the reply below shrinks", (host: ScrollFixture) => height(host, "row-59", 20)],
])("keeps the message being read still while %s", async (_, change) => {
  const { host, visible, wheel, largestMove } = await mount();
  await wheel(-100, 4);
  const reading = visible();
  expect(await largestMove(reading, () => change(host))).toBeLessThan(1);
  await frames(30);
  expect(await largestMove(reading, () => {})).toBeLessThan(1);
});

it("moves only as far as the wheel while rows around the reader change size", async () => {
  const { host, thread, top, visible, wheel } = await mount();
  await wheel(-120, 3);
  for (let step = 0; step < 40; step++) {
    const reading = visible();
    const before = top(reading);
    const position = thread.scrollTop;
    height(host, "row-59", 100 + step * 23);
    for (const [index, element] of [...host.rows.values()].entries()) {
      if (index % 7 === step % 7 && top(`row-${index}`) < 0) {
        element.style.height = `${80 + ((step * 37) % 200)}px`;
      }
    }
    await wheel(-60);
    if (position > 60) {
      expect(Math.abs(top(reading) - before - 60)).toBeLessThan(1);
    }
  }
});

it("stays at the end while a reply grows, and leaves when the reader scrolls up", async () => {
  const { host, distance, wheel } = await mount();
  for (let step = 1; step <= 10; step++) {
    height(host, "row-59", 100 + step * 40);
    await frame();
    await frame();
    expect(distance()).toBe(0);
  }
  await wheel(-60);
  height(host, "row-59", 900);
  await frames(20);
  expect(distance()).toBeGreaterThan(8);
  await wheel(2000, 2);
  height(host, "row-59", 1000);
  await frames(20);
  expect(distance()).toBe(0);
});

it("goes straight down to the latest message while a reply grows", async () => {
  const { host, thread, distance, wheel } = await mount();
  await wheel(-400, 10);
  await frames(15);
  let backwards = 0;
  let last: number | undefined;
  scheduleChatScroll(host.policy, true, true, { source: "manual" });
  for (let step = 0; step < 60; step++) {
    height(host, "row-59", 100 + step * 10);
    await frame();
    const element = expectDefined(host.rows.get("row-57"), "row-57");
    const position = element.isConnected ? element.getBoundingClientRect().top : undefined;
    if (last !== undefined && position !== undefined) {
      backwards = Math.max(backwards, position - last);
    }
    last = position;
  }
  expect(backwards).toBeLessThan(1);
  await frames(20);
  expect(distance()).toBe(0);
  expect(thread.scrollHeight).toBeGreaterThan(thread.clientHeight);
});

it("lets the reader stop the trip to the latest message", async () => {
  const { host, distance, visible, wheel, largestMove } = await mount();
  await wheel(-400, 10);
  await frames(15);
  host.transcript.scrollToEnd({ behavior: "smooth" });
  await frames(3);
  await wheel(-30);
  await frame();
  expect(host.transcript.isProgrammaticScroll).toBe(false);
  expect(distance()).toBeGreaterThan(8);
  expect(await largestMove(visible(), () => height(host, "row-59", 500))).toBeLessThan(1);
});

it("reaches the first message with Home and the last with End", async () => {
  const { thread, top, distance, host } = await mount();
  const press = (key: string) =>
    thread.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  press("Home");
  await expect.poll(() => host.transcript.isPositionSettled && top("row-0")).toBeCloseTo(0, 0);
  press("End");
  thread.scrollTo({ top: 0 });
  await expect.poll(distance).toBe(0);
});

it("keeps a clicked disclosure under the pointer while its row opens", async () => {
  const { host, top, largestMove } = await mount();
  const row = expectDefined(host.rows.get("row-58"), "row-58");
  const button = document.createElement("button");
  button.setAttribute("aria-expanded", "false");
  row.replaceChildren(button);
  await frames(2);
  const before = top("row-58");
  const moved = await largestMove("row-58", () => {
    button.click();
    row.style.height = "700px";
  });
  expect(moved).toBeLessThan(1);
  expect(top("row-58")).toBeCloseTo(before, 0);
});

it("holds the message under a resting finger until it lifts and after", async () => {
  const { host, thread, visible, wheel, largestMove } = await mount();
  await wheel(-100, 4);
  await frames(15);
  const touch = new Touch({ identifier: 1, target: thread });
  const send = (type: string, touches: Touch[]) =>
    thread.dispatchEvent(new TouchEvent(type, { touches, changedTouches: [touch], bubbles: true }));
  send("touchstart", [touch]);
  const reading = visible();
  expect(
    await largestMove(reading, () => {
      host.add(keys(30, "older"), 90, true);
      height(host, "row-59", 600);
      height(host, "row-50", 260);
    }),
  ).toBeLessThan(1);
  expect(await largestMove(reading, () => send("touchend", []))).toBeLessThan(1);
});

it("returns to the same place after the chat was hidden", async () => {
  const { host, visible, wheel, top } = await mount();
  await wheel(-100, 6);
  await frames(15);
  const reading = visible();
  const before = top(reading);
  host.style.display = "none";
  await frames(5);
  host.style.display = "block";
  await frames(20);
  expect(top(reading)).toBeCloseTo(before, 0);
});

it.each([true, false])(
  "keeps its place when the composer grows (following: %s)",
  async (follows) => {
    const { host, distance, visible, wheel, top } = await mount();
    if (!follows) {
      await wheel(-100, 6);
      await frames(15);
    }
    const reading = visible();
    const before = top(reading);
    host.resize(300);
    await frames(20);
    expect(distance() === 0).toBe(follows);
    expect(top(reading)).toBeCloseTo(follows ? before - 100 : before, 0);
  },
);

it("keeps a focused row mounted while the reader scrolls away", async () => {
  const { host, thread, wheel } = await mount();
  thread.addEventListener("focusin", (event) =>
    host.transcript.renderSession(SESSION, (session) => session.handleFocusIn(event)),
  );
  const row = expectDefined(host.rows.get("row-59"), "row-59");
  const input = document.createElement("input");
  row.replaceChildren(input);
  input.focus({ preventScroll: true });
  await wheel(-300, 16);
  await frames(20);
  expect(row.isConnected).toBe(true);
  expect(document.activeElement).toBe(input);
});

it.each([
  [{ deltaY: -120 }, false],
  [{ deltaY: 120 }, true],
  [{ deltaX: 120, deltaY: -1 }, true],
  [{ deltaY: -120, ctrlKey: true }, true],
  [{ deltaY: -120, shiftKey: true }, true],
] as const)("decides from the wheel %j whether to keep following", async (input, follows) => {
  const { host, thread } = await mount();
  thread.dispatchEvent(new WheelEvent("wheel", { bubbles: true, ...input }));
  expect(host.policy.chatFollowLocked).toBe(!follows);
});

it.each([
  { top: 120, overscroll: "auto", follows: true },
  { top: 0, overscroll: "auto", follows: false },
  { top: 0, overscroll: "contain", follows: true },
])("leaves a nested scroller its own wheel (%j)", async ({ top, overscroll, follows }) => {
  const { host } = await mount();
  const nested = document.createElement("div");
  nested.style.cssText = `height: 80px; overflow-y: auto; overscroll-behavior-y: ${overscroll}`;
  const inner = document.createElement("div");
  inner.style.height = "400px";
  nested.append(inner);
  host.rows.get("row-59")!.replaceChildren(nested);
  nested.scrollTop = top;
  nested.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
  expect(host.policy.chatFollowLocked).toBe(!follows);
});

it("names the message in the middle of the screen as the current one", async () => {
  const { host, thread, distance, top, wheel } = await mount();
  const ids = [...host.rows.keys()];
  const identity = new Map(ids.map((id) => [id, id]));
  const current = () =>
    host.transcript.renderSession(SESSION, (session) => session.activeMessageId(ids));
  host.transcript.renderSession(SESSION, (session) => session.syncMessageRows(identity, identity));
  host.requestRender();
  await host.settleUpdates();
  await frames(2);
  expect(current()).toBe("row-59");
  await wheel(-250, 6);
  await frames(15);
  const middle = thread.clientHeight / 2;
  expect(current()).toBe(ids.findLast((id) => host.rows.get(id)?.isConnected && top(id) <= middle));
  await wheel(3000, 2);
  expect(distance()).toBe(0);
  expect(current()).toBe("row-59");
});

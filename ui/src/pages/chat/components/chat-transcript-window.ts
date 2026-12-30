import type { TranscriptRow } from "./chat-transcript-layout.ts";

const TAIL_PX = 1800;
const TAIL_ROWS = 40;
const UNKNOWN_ROW_PX = 24;
const STEP_ROWS = 3;
const KEEP_SCREENS = 5;
const LOAD_SCREENS = 3;

export type TranscriptWindow = {
  start: number;
  end: number;
  tail: number;
  gap: number;
};

type WindowView = {
  viewport: HTMLElement;
  content: HTMLElement;
  render: () => boolean;
  following: boolean;
};

export class TranscriptRowWindow {
  current: TranscriptWindow = { start: 0, end: 0, tail: 0, gap: 0 };
  rows: readonly TranscriptRow[] = [];
  readonly #heights = new Map<string, number>();
  #width = 0;

  reset(): void {
    this.rows = [];
    this.#heights.clear();
    this.current = { start: 0, end: 0, tail: 0, gap: 0 };
  }

  restore({ rows, current }: Pick<TranscriptRowWindow, "rows" | "current">): void {
    this.rows = rows;
    this.current = current;
  }

  accept(rows: readonly TranscriptRow[]): Pick<TranscriptRowWindow, "rows" | "current"> {
    const before = { rows: this.rows, current: this.current };
    if (rows !== this.rows) {
      this.#follow(rows);
    }
    return before;
  }

  #follow(rows: readonly TranscriptRow[]): void {
    const previous = this.rows;
    this.rows = rows;
    const indexes = new Map(rows.map((row, index) => [row.key, index]));
    const find = (from: number) => {
      for (let index = from; index < previous.length; index++) {
        const next = indexes.get(previous[index]!.key);
        if (next !== undefined) {
          return next;
        }
      }
      return undefined;
    };
    const { start, end, tail } = this.current;
    const nextTail = find(tail);
    if (nextTail === undefined) {
      this.toTail();
      return;
    }
    const nextStart = Math.min(nextTail, find(start) ?? nextTail);
    const nextEnd = end >= tail ? nextTail : (find(end) ?? nextTail);
    this.#set(nextStart, Math.min(nextTail, Math.max(nextStart, nextEnd)), nextTail);
  }

  toTail(): void {
    const { rows } = this;
    let tail = rows.length;
    let height = 0;
    while (tail > 0 && height < TAIL_PX && rows.length - tail < TAIL_ROWS) {
      const row = rows[--tail]!;
      height += this.#heights.get(row.key) ?? row.estimatedSize ?? UNKNOWN_ROW_PX;
    }
    this.#set(tail, tail, tail);
  }

  contains(index: number): boolean {
    const { start, end, tail } = this.current;
    return (index >= start && index < end) || index >= tail;
  }

  moveTo(index: number): void {
    if (!this.contains(index)) {
      this.#set(index, index + 1, this.current.tail);
    }
  }

  rowAt(offset: number): { rowKey: string; top: number } | undefined {
    let top = 0;
    for (const row of this.rows) {
      const size = this.#size(row);
      if (top + size > offset) {
        return { rowKey: row.key, top: top - offset };
      }
      top += size;
    }
    const last = this.rows.at(-1);
    return last && { rowKey: last.key, top: 0 };
  }

  heightAbove(): number {
    return this.#sum(0, this.current.start);
  }

  measure(content: HTMLElement): void {
    if (content.clientWidth !== this.#width) {
      this.#width = content.clientWidth;
      this.#heights.clear();
    }
    for (const row of content.children) {
      if (row instanceof HTMLElement && row.dataset.virtualRowKey && !row.dataset.retained) {
        const { height } = row.getBoundingClientRect();
        if (height) {
          this.#heights.set(row.dataset.virtualRowKey, height);
        }
      }
    }
  }

  update({ viewport, content, render, following }: WindowView): boolean {
    this.measure(content);
    const { rows } = this;
    const screen = viewport.clientHeight;
    const view = viewport.getBoundingClientRect();
    const gap = content.querySelector(":scope > [data-transcript-gap]")?.getBoundingClientRect();
    const near = LOAD_SCREENS * screen;
    const from = { ...this.current };
    let { start, end, tail } = from;
    let direction: "up" | "down" | null = null;
    if (gap && gap.bottom <= view.top) {
      start = end = tail;
    } else if (gap && gap.top < view.top - near && gap.bottom > view.bottom + near) {
      let top = gap.top;
      let index = end;
      while (index < tail && top < view.top) {
        top += this.#size(rows[index++]!);
      }
      start = Math.max(0, index - 1);
      end = index;
    } else if (gap && gap.top < view.bottom + near) {
      direction = "down";
    }
    if (!direction && start > 0 && content.getBoundingClientRect().top > view.top - near) {
      direction = "up";
    }
    const top = view.top - KEEP_SCREENS * screen;
    const bottom = view.bottom + KEEP_SCREENS * screen;
    const wholeTail = start === tail;
    for (const row of content.children) {
      if (!(row instanceof HTMLElement) || !row.dataset.index || row.dataset.retained) {
        continue;
      }
      const index = Number(row.dataset.index);
      const bounds = row.getBoundingClientRect();
      if (wholeTail && following && index < rows.length - 1 && bounds.bottom < top) {
        tail = Math.max(tail, index + 1);
        start = end = tail;
      } else if (index >= start && index < end && bounds.bottom < top) {
        start = index + 1;
      } else if (index >= start && index < end && bounds.top > bottom) {
        end = index;
      }
    }
    const moved = start !== from.start || end !== from.end || tail !== from.tail;
    if (!moved && !direction) {
      return false;
    }
    if (moved) {
      this.#set(start, end, tail);
      if (!render()) {
        return true;
      }
    }
    if (!direction) {
      return true;
    }
    const listTop = content.getBoundingClientRect().top;
    const budget = listTop > view.top - 2 * screen ? 14 : 6;
    const started = performance.now();
    do {
      if (!this.extend(direction) || !render()) {
        break;
      }
    } while (performance.now() - started < budget);
    return true;
  }

  extend(direction: "up" | "down"): boolean {
    const { start, end, tail } = this.current;
    if (direction === "up" ? start === 0 : end >= tail) {
      return false;
    }
    if (direction === "up") {
      this.#set(Math.max(0, start - STEP_ROWS), end, tail);
    } else {
      this.#set(start, Math.min(tail, end + STEP_ROWS), tail);
    }
    return true;
  }

  #set(start: number, end: number, tail: number): void {
    this.current = { start, end, tail, gap: this.#sum(end, tail) };
  }

  #size(row: TranscriptRow): number {
    return (
      this.#heights.get(row.key) ?? Math.min(UNKNOWN_ROW_PX, row.estimatedSize ?? UNKNOWN_ROW_PX)
    );
  }

  #sum(from: number, to: number): number {
    let height = 0;
    for (let index = from; index < to; index++) {
      height += this.#size(this.rows[index]!);
    }
    return height;
  }
}

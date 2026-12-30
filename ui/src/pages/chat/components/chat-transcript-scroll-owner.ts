import { TranscriptGrowth } from "./chat-transcript-growth.ts";
import { publishTranscriptScroll } from "./chat-transcript-scroll-events.ts";

const REST_MS = 150;
const REST_FRAMES = 5;
const GLIDE_MS = 260;

type Mark = { element: HTMLElement; top: number };

type ScrollOwnerHost = {
  readonly scrollElement: HTMLDivElement | null;
  readonly contentElement: HTMLDivElement | null;
  readonly canFollowEnd: boolean;
  readonly indicators: Iterable<HTMLElement>;
  updateWindow(): boolean;
};

const nativeScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");

function boxOf(content: HTMLElement): HTMLElement {
  return content.parentElement ?? content;
}

export class TranscriptScrollOwner {
  touching = false;
  #element: HTMLDivElement | null = null;
  #top = 0;
  #shift = 0;
  #marks: Mark[] = [];
  #control: HTMLElement | null = null;
  #hidden = false;
  #movedAt = 0;
  #stillFrames = 0;
  #written: number | null = null;
  #frame = 0;
  #glide: { frame: number } | null = null;
  readonly #growth: TranscriptGrowth;

  constructor(private readonly host: ScrollOwnerHost) {
    this.#growth = new TranscriptGrowth(host.indicators);
  }

  holdIndicator(indicator: HTMLElement): void {
    this.#growth.hold(indicator);
  }

  get gliding(): boolean {
    return this.#glide !== null;
  }

  get moving(): boolean {
    return this.touching || this.#stillFrames < REST_FRAMES || this.#sinceMove < REST_MS;
  }

  get readerActive(): boolean {
    return this.touching || this.#sinceMove < REST_MS;
  }

  get following(): boolean {
    return this.host.canFollowEnd && this.#control === null;
  }

  get endDistance(): number {
    return this.#element ? -this.#top : 0;
  }

  get startDistance(): number {
    const element = this.#element;
    const content = this.host.contentElement;
    return element && content
      ? element.getBoundingClientRect().top - content.getBoundingClientRect().top
      : 0;
  }

  get readingRow(): { rowKey?: string; rowTop?: number } {
    const mark = this.#marks.find(({ element }) => element.dataset.virtualRowKey);
    return mark ? { rowKey: mark.element.dataset.virtualRowKey, rowTop: mark.top } : {};
  }

  get #sinceMove(): number {
    return performance.now() - this.#movedAt;
  }

  attach(element: HTMLDivElement): void {
    this.#element = element;
    element.classList.add("chat-thread--from-end");
    Object.defineProperty(element, "scrollTop", {
      configurable: true,
      get: () => element.scrollHeight - element.clientHeight + this.#read(element),
      set: (top: number) => {
        this.#write(top - element.scrollHeight + element.clientHeight);
      },
    });
    this.#top = this.#read(element);
  }

  detach(): void {
    this.stop();
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    if (this.#element) {
      Reflect.deleteProperty(this.#element, "scrollTop");
      this.#element.classList.remove("chat-thread--from-end");
    }
    this.#element = null;
    this.#marks = [];
    this.#control = null;
    this.#growth.forget();
    this.#shift = 0;
    this.touching = false;
  }

  readerInput(): void {
    this.#movedAt = performance.now();
    this.#stillFrames = 0;
    this.#control = null;
    this.#releaseGrowth();
    this.stop();
    this.schedule();
  }

  scrolled(): { delta: number; programmatic: boolean } {
    const element = this.#element;
    if (!element?.clientHeight) {
      return { delta: 0, programmatic: true };
    }
    const top = this.#read(element);
    const delta = top - this.#top;
    const programmatic = this.gliding || top === this.#written;
    this.#written = null;
    if (!programmatic) {
      this.#movedAt = performance.now();
      this.#stillFrames = 0;
    }
    this.settle();
    return { delta, programmatic };
  }

  holdControl(control: HTMLElement): void {
    const element = this.#element;
    if (element) {
      this.#releaseGrowth();
      this.#control = control;
      this.#marks = [this.#mark(control, element.getBoundingClientRect().top)];
    }
  }

  settle(): void {
    const element = this.#element;
    const content = this.host.contentElement;
    if (!element || !content) {
      return;
    }
    if (!element.clientHeight) {
      this.#hidden = true;
      return;
    }
    if (this.#hidden) {
      this.#hidden = false;
      this.#write(this.#top);
    }
    this.schedule();
    if (this.gliding) {
      this.#top = this.#read(element);
      this.#growth.forget();
      return;
    }
    if (this.following) {
      this.#follow(element, content);
      return;
    }
    const view = element.getBoundingClientRect().top;
    const top = this.#read(element);
    const mark = this.#marks.find(
      (candidate) => candidate.element.isConnected && candidate.element.getClientRects().length > 0,
    );
    if (mark) {
      const expected = mark.top - (top - this.#top);
      const drift = mark.element.getBoundingClientRect().top - view - expected;
      if (Math.abs(drift) >= 0.05) {
        this.#setShift(content, this.#shift - drift);
      }
    }
    this.#top = top;
    this.#growth.forget();
    this.#marks =
      this.#control?.isConnected === true
        ? [this.#mark(this.#control, view)]
        : this.#captureMarks(element, content, view);
  }

  toEnd(behavior: ScrollBehavior, done: () => void): void {
    const element = this.#element;
    this.#control = null;
    if (!element || behavior !== "smooth") {
      this.stop();
      done();
      this.settle();
      return;
    }
    if (this.#glide) {
      return;
    }
    this.glideTo(() => 0, behavior, done);
  }

  glideTo(target: () => number, behavior: ScrollBehavior, done: () => void): void {
    this.stop();
    this.#control = null;
    const element = this.#element;
    const content = this.host.contentElement;
    if (!element || !content) {
      return;
    }
    this.#fold(content, true);
    this.#marks = [];
    const finish = () => {
      this.#glide = null;
      done();
      this.settle();
    };
    if (behavior !== "smooth") {
      this.#write(target());
      finish();
      return;
    }
    const goal = target();
    const reach = element.clientHeight;
    const from = Math.min(goal + reach, Math.max(goal - reach, this.#read(element)));
    const start = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / GLIDE_MS));
      const to = target();
      const next = from + (to - from) * (1 - (1 - progress) ** 3);
      const current = this.#read(element);
      this.#write(
        progress === 1 ? to : to >= from ? Math.max(current, next) : Math.min(current, next),
      );
      if (progress === 1) {
        finish();
      } else if (this.#glide) {
        this.#glide.frame = requestAnimationFrame(step);
      }
    };
    this.#glide = { frame: requestAnimationFrame(step) };
  }

  stop(): void {
    if (this.#glide) {
      cancelAnimationFrame(this.#glide.frame);
      this.#glide = null;
      this.#marks = [];
    }
  }

  place(element: HTMLElement, top: number | "center"): number {
    const viewport = this.#element;
    if (!viewport) {
      return 0;
    }
    const view = viewport.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const wanted = top === "center" ? Math.max(0, (view.height - rect.height) / 2) : top;
    return Math.min(0, this.#read(viewport) + rect.top - view.top - wanted);
  }

  fitBox(): void {
    const content = this.host.contentElement;
    const box = content && boxOf(content);
    if (box && box !== this.#element) {
      box.style.height = `${box.getBoundingClientRect().height + this.#hiddenAbove(box)}px`;
    }
  }

  #hiddenAbove(box: HTMLElement): number {
    const first = box.firstElementChild ?? box;
    return box.getBoundingClientRect().top - first.getBoundingClientRect().top;
  }

  schedule(): void {
    this.#frame ||= requestAnimationFrame(() => {
      this.#frame = 0;
      this.#stillFrames++;
      const working = this.host.updateWindow();
      this.settle();
      if (this.#resizeBox() || working || (this.moving && !this.touching)) {
        this.schedule();
      } else if (this.#stillFrames === REST_FRAMES || this.#sinceMove < 2 * REST_MS) {
        this.#publishRest();
      }
    });
  }

  #publishRest(): void {
    if (this.#element) {
      publishTranscriptScroll(this.#element, {
        type: "offset",
        delta: 0,
        scrolling: false,
        touching: this.touching,
        programmatic: false,
      });
    }
  }

  #read(element: HTMLElement): number {
    return Number(nativeScrollTop?.get?.call(element) ?? 0);
  }

  #write(top: number): void {
    const element = this.#element;
    if (!element) {
      return;
    }
    const before = this.#read(element);
    nativeScrollTop?.set?.call(element, top);
    this.#top = this.#read(element);
    if (this.#top !== before) {
      this.#written = this.#top;
    }
  }

  #setShift(content: HTMLElement, shift: number): void {
    this.#shift = shift;
    content.style.marginBottom = shift ? `${-shift}px` : "";
  }

  #follow(element: HTMLElement, content: HTMLElement): void {
    this.#marks = [];
    if (this.#shift) {
      this.#setShift(content, 0);
    }
    const atEnd = this.#read(element) === 0;
    if (!atEnd && !this.touching) {
      this.#write(0);
    }
    this.#top = this.#read(element);
    if (!atEnd) {
      this.#growth.forget();
    }
    this.#growth.follow(content, element.clientHeight);
  }

  #releaseGrowth(): void {
    const content = this.host.contentElement;
    const offset = content && this.#growth.offset(content);
    this.#growth.cancel();
    if (content && offset) {
      this.#setShift(content, this.#shift + offset);
    }
  }

  #fold(content: HTMLElement, exact: boolean): void {
    const whole = Math.round(this.#shift);
    if (whole && this.#element) {
      const box = boxOf(content);
      const top = this.#read(this.#element);
      box.style.height = `${Math.max(box.offsetHeight, content.offsetHeight)}px`;
      this.#setShift(content, exact ? 0 : this.#shift - whole);
      this.#write(top - whole);
      if (this.#top !== top - whole) {
        this.#marks = [];
        this.#control = null;
      }
    }
  }

  #resizeBox(): boolean {
    const element = this.#element;
    const content = this.host.contentElement;
    const box = content && boxOf(content);
    if (!element?.clientHeight || !box || box === element) {
      return false;
    }
    if (this.#shift && !this.gliding && !this.touching && -this.#top < 1.5 * element.clientHeight) {
      this.#fold(content, false);
      this.settle();
    }
    const bounds = box.getBoundingClientRect();
    const missing = this.#hiddenAbove(box);
    if (Math.abs(missing) < 0.5) {
      return false;
    }
    const left = element.getBoundingClientRect().top - bounds.top;
    if (this.moving && (missing < 0 || left > 1.5 * element.clientHeight)) {
      return true;
    }
    box.style.height = `${bounds.height + missing}px`;
    this.settle();
    return false;
  }

  #mark(element: HTMLElement, view: number): Mark {
    return { element, top: element.getBoundingClientRect().top - view };
  }

  #captureMarks(element: HTMLElement, content: HTMLElement, view: number): Mark[] {
    const marks: Mark[] = [];
    let level: Element = content;
    for (;;) {
      let next: HTMLElement | undefined;
      let rect: DOMRect | undefined;
      for (const child of level.children) {
        if (
          !(child instanceof HTMLElement) ||
          child.matches("[data-transcript-gap], [data-retained], .chat-virtual-header")
        ) {
          continue;
        }
        const bounds = child.getBoundingClientRect();
        if (!bounds.height || bounds.bottom <= view + 1) {
          continue;
        }
        next ??= child;
        rect ??= bounds;
        if (bounds.top >= view - 1 || child.childElementCount > 1) {
          next = child;
          rect = bounds;
          break;
        }
      }
      if (!next || !rect) {
        break;
      }
      const { position } = getComputedStyle(next);
      if (position === "absolute" || position === "sticky" || position === "fixed") {
        break;
      }
      marks.unshift({ element: next, top: rect.top - view });
      level = next;
    }
    const row = marks[0]?.element.closest<HTMLElement>(".chat-virtual-row");
    const following = row?.nextElementSibling;
    if (following instanceof HTMLElement && following.matches(".chat-virtual-row")) {
      const mark = this.#mark(following, view);
      const oldest = row?.dataset.index === "0" && mark.top < element.clientHeight;
      marks.splice(oldest ? 0 : 1, 0, mark);
    }
    return marks;
  }
}

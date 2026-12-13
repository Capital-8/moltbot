import { afterEach, expect, it, vi } from "vitest";
import { createAgentArcMotion } from "./agent-arc-motion.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("opens the same five seats without extending the animation for hidden agents", () => {
  vi.useFakeTimers();
  const frame = vi.spyOn(window, "requestAnimationFrame");
  function openAndSelect(count: number) {
    const root = document.createElement("div");
    const faces = Array.from({ length: count }, () => {
      const button = root.appendChild(document.createElement("button"));
      button.className = "agent-arc__face";
      return button;
    });
    const motion = createAgentArcMotion({
      root,
      tip: document.createElement("span"),
      picker: () => undefined,
      nameElement: () => undefined,
      touch: false,
      reducedMotion: false,
      disabled: () => false,
      name: String,
      labels: String,
      pick: (index) => motion.setCurrent(index),
    });
    try {
      motion.setFaces(faces, 0);
      vi.runAllTimers();
      frame.mockClear();
      motion.setMenuOpen(true);
      vi.runAllTimers();
      const frames = frame.mock.calls.length;
      expect(faces.filter((face) => face.style.visibility !== "hidden")).toHaveLength(5);
      const distant = faces[Math.floor(count / 2)]!;
      distant.click();
      vi.runAllTimers();
      expect(distant.dataset.off).toBe("0");
      expect(distant.style.visibility).not.toBe("hidden");
      expect(distant.tabIndex).toBe(0);
      return frames;
    } finally {
      motion.dispose();
    }
  }
  expect(openAndSelect(100)).toBe(openAndSelect(8));
});

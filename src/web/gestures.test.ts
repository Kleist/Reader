import { describe, expect, it } from "vitest";
import {
  cardTransform,
  dragIntent,
  flingOffset,
  isScrolledToEnd,
  PULL_TO_READ,
  pullProgress,
  releasedSwipe,
  releaseVelocity,
  swipeThreshold,
  wheelPull,
} from "./gestures.ts";

describe("dragIntent", () => {
  it("is undecided until the pointer has moved past the slop", () => {
    expect(dragIntent(5, 3)).toBe("undecided");
    expect(dragIntent(-9, 9)).toBe("undecided");
  });

  it("treats clearly horizontal drags as swipes", () => {
    expect(dragIntent(30, 5)).toBe("horizontal");
    expect(dragIntent(-30, 15)).toBe("horizontal");
  });

  it("leaves vertical and diagonal drags to scrolling", () => {
    expect(dragIntent(2, 40)).toBe("vertical");
    expect(dragIntent(30, -20)).toBe("vertical");
  });
});

describe("swipeThreshold", () => {
  it("is 30% of the width on a phone", () => {
    expect(swipeThreshold(400)).toBe(120);
  });

  it("is capped on wide screens", () => {
    expect(swipeThreshold(1600)).toBe(150);
  });
});

describe("releasedSwipe", () => {
  it("commits a drag past the threshold in its direction", () => {
    expect(releasedSwipe(130, 0, 400)).toBe("swipeRight");
    expect(releasedSwipe(-120, 0, 400)).toBe("swipeLeft");
  });

  it("snaps back a slow drag below the threshold", () => {
    expect(releasedSwipe(100, 0.1, 400)).toBeNull();
    expect(releasedSwipe(-100, 0, 400)).toBeNull();
  });

  it("commits a fast flick below the threshold", () => {
    expect(releasedSwipe(60, 0.8, 400)).toBe("swipeRight");
    expect(releasedSwipe(-60, -0.8, 400)).toBe("swipeLeft");
  });

  it("ignores a flick that is too short or against the drag", () => {
    expect(releasedSwipe(20, 2, 400)).toBeNull();
    expect(releasedSwipe(60, -0.8, 400)).toBeNull();
  });
});

describe("releaseVelocity", () => {
  it("is zero without movement over time", () => {
    expect(releaseVelocity([])).toBe(0);
    expect(releaseVelocity([{ x: 10, t: 5 }])).toBe(0);
  });

  it("uses only the most recent samples", () => {
    const samples = [
      { x: 0, t: 0 },
      { x: 10, t: 400 },
      { x: 60, t: 450 },
      { x: 110, t: 500 },
    ];
    expect(releaseVelocity(samples)).toBe(1);
  });
});

describe("cardTransform", () => {
  it("moves and tilts the card with the drag", () => {
    expect(cardTransform(200, 400, false)).toBe("translateX(200px) rotate(6deg)");
    expect(cardTransform(-800, 400, false)).toBe("translateX(-800px) rotate(-12deg)");
  });

  it("does not tilt when motion is reduced", () => {
    expect(cardTransform(200, 400, true)).toBe("translateX(200px)");
  });
});

describe("flingOffset", () => {
  it("sends the card off screen on the side it was swiped to", () => {
    expect(flingOffset("swipeRight", 400)).toBe(600);
    expect(flingOffset("swipeLeft", 400)).toBe(-600);
  });
});

describe("isScrolledToEnd", () => {
  it("is true once the last pixel is in view", () => {
    expect(isScrolledToEnd({ scrollTop: 1200, clientHeight: 800, scrollHeight: 2000 })).toBe(true);
    expect(isScrolledToEnd({ scrollTop: 1198.5, clientHeight: 800, scrollHeight: 2000 })).toBe(
      true,
    );
  });

  it("is false above the end", () => {
    expect(isScrolledToEnd({ scrollTop: 1000, clientHeight: 800, scrollHeight: 2000 })).toBe(false);
  });

  it("is false for content that does not scroll", () => {
    expect(isScrolledToEnd({ scrollTop: 0, clientHeight: 800, scrollHeight: 800 })).toBe(false);
  });
});

describe("pullProgress", () => {
  it("fills from nothing to full over PULL_TO_READ pixels", () => {
    expect(pullProgress(0)).toBe(0);
    expect(pullProgress(PULL_TO_READ / 2)).toBe(0.5);
    expect(pullProgress(PULL_TO_READ * 3)).toBe(1);
    expect(pullProgress(-50)).toBe(0);
  });
});

describe("wheelPull", () => {
  it("counts half of the wheel's movement in pixels", () => {
    expect(wheelPull({ deltaY: 100, deltaMode: 0 }, 800)).toBe(50);
    expect(wheelPull({ deltaY: 3, deltaMode: 1 }, 800)).toBe(24);
    expect(wheelPull({ deltaY: 1, deltaMode: 2 }, 800)).toBe(400);
  });

  it("needs several mouse notches to read an article", () => {
    expect(wheelPull({ deltaY: 100, deltaMode: 0 }, 800) * 3).toBeLessThan(PULL_TO_READ);
  });
});

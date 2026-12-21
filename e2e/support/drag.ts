import type { Locator, Page } from "@playwright/test";

type Point = { x: number; y: number };
type Drag = { dx: number; dy?: number; steps?: number; holdMs?: number; from?: Point };

/**
 * Drags across the current article like a finger (touch devices) or a mouse,
 * from its centre or `from`. `holdMs` pauses before release, so the drag has no fling.
 */
export async function dragCard(
  page: Page,
  hasTouch: boolean,
  { dx, dy = 0, steps = 12, holdMs = 0, from }: Drag,
) {
  const box = await page.getByRole("article").boundingBox();
  if (!box) throw new Error("No article on screen");
  const { x, y } = from ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const at = (i: number) => ({ x: x + (dx * i) / steps, y: y + (dy * i) / steps });

  if (hasTouch) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at(0)] });
    for (let i = 1; i <= steps; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at(i)] });
      await page.waitForTimeout(16);
    }
    if (holdMs) await page.waitForTimeout(holdMs);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(at(i).x, at(i).y);
      await page.waitForTimeout(16);
    }
    if (holdMs) await page.waitForTimeout(holdMs);
    await page.mouse.up();
  }
}

/**
 * Moves one finger through `points` (absolute page positions), 16ms apart, then
 * lifts it, or with `cancel` has the system take the touch away instead.
 */
export async function touchPath(
  page: Page,
  points: readonly { x: number; y: number }[],
  { holdMs = 0, cancel = false } = {},
) {
  const [start, ...rest] = points;
  if (!start) return;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
  for (const point of rest) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point] });
    await page.waitForTimeout(16);
  }
  if (holdMs) await page.waitForTimeout(holdMs);
  await cdp.send("Input.dispatchTouchEvent", {
    type: cancel ? "touchCancel" : "touchEnd",
    touchPoints: [],
  });
  await cdp.detach();
}

/** Drags a list row sideways by `dx`, like a finger (touch devices) or a mouse. */
export async function dragRow(page: Page, hasTouch: boolean, row: Locator, dx: number, steps = 12) {
  const box = await row.boundingBox();
  if (!box) throw new Error("Row is not visible");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const at = (i: number) => ({ x: x + (dx * i) / steps, y });

  if (hasTouch) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at(0)] });
    for (let i = 1; i <= steps; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at(i)] });
      await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(at(i).x, at(i).y);
      await page.waitForTimeout(16);
    }
    await page.mouse.up();
  }
}

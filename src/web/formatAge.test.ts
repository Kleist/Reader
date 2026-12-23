import { describe, expect, it } from "vitest";
import { formatAge } from "./formatAge.ts";

const now = Date.parse("2026-12-20T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const age = (ms: number) => formatAge(new Date(now - ms).toISOString(), now);

describe("formatAge", () => {
  it("counts whole hours for the first day", () => {
    expect(age(0)).toBe("0 h");
    expect(age(HOUR - 1)).toBe("0 h");
    expect(age(2 * HOUR)).toBe("2 h");
    expect(age(DAY - 1)).toBe("23 h");
  });

  it("counts whole days up to a month", () => {
    expect(age(DAY)).toBe("1 d");
    expect(age(30 * DAY)).toBe("30 d");
  });

  it("counts months from then on, also past a year", () => {
    expect(age(31 * DAY)).toBe("1 m");
    expect(age(61 * DAY)).toBe("2 m");
    expect(age(365 * DAY)).toBe("12 m");
    expect(age(800 * DAY)).toBe("26 m");
  });

  it("shows a date in the future as brand new", () => {
    expect(age(-3 * HOUR)).toBe("0 h");
  });

  it("gives nothing for a date it can't read", () => {
    expect(formatAge("soon", now)).toBeNull();
  });
});

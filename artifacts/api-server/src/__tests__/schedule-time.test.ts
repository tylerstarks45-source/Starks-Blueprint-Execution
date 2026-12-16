import { describe, expect, it } from "vitest";
import { computeNextRunAt } from "../lib/runtime/schedule-time";

describe("computeNextRunAt", () => {
  it("adds minute intervals without changing seconds or milliseconds", () => {
    const from = new Date("2026-01-15T10:20:30.500Z");
    const next = computeNextRunAt("every_n_minutes", { intervalMinutes: 15 }, from);
    expect(next.getTime() - from.getTime()).toBe(15 * 60_000 - 30_500);
    expect(next.getSeconds()).toBe(0);
    expect(next.getMilliseconds()).toBe(0);
  });

  it("uses today's daily occurrence when it is still in the future", () => {
    const from = new Date(2026, 0, 15, 8, 30, 0, 0);
    const next = computeNextRunAt("daily", { hour: 9, minute: 15 }, from);
    expect(next.getFullYear()).toBe(2026);
    expect(next.getMonth()).toBe(0);
    expect(next.getDate()).toBe(15);
    expect(next.getHours()).toBe(9);
    expect(next.getMinutes()).toBe(15);
  });

  it("advances a passed daily occurrence to tomorrow", () => {
    const from = new Date(2026, 0, 15, 10, 30, 0, 0);
    const next = computeNextRunAt("daily", { hour: 9, minute: 15 }, from);
    expect(next.getDate()).toBe(16);
    expect(next.getHours()).toBe(9);
  });

  it("advances a passed weekly occurrence to next week", () => {
    const from = new Date(2026, 0, 15, 10, 30, 0, 0); // Thursday
    const next = computeNextRunAt("weekly", { dayOfWeek: 4, hour: 9, minute: 0 }, from);
    expect(next.getDate()).toBe(22);
    expect(next.getHours()).toBe(9);
  });
});

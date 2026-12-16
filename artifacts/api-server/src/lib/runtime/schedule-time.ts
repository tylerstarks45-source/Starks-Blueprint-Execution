export const SCHEDULE_TYPES = ["every_n_minutes", "every_n_hours", "daily", "weekly"] as const;
export type ScheduleType = (typeof SCHEDULE_TYPES)[number];

// Compute next run time from a schedule config.
// Returns the nearest future occurrence — could be today/this-week if the
// target time hasn't passed yet, or the next period otherwise.
export function computeNextRunAt(scheduleType: ScheduleType, scheduleConfig: Record<string, unknown>, from: Date = new Date()): Date {
  switch (scheduleType) {
    case "every_n_minutes": {
      const n = Math.max(1, Number(scheduleConfig["intervalMinutes"] ?? 15));
      const next = new Date(from);
      next.setMinutes(next.getMinutes() + n, 0, 0);
      return next;
    }
    case "every_n_hours": {
      const n = Math.max(1, Number(scheduleConfig["intervalHours"] ?? 1));
      const next = new Date(from);
      next.setHours(next.getHours() + n, 0, 0, 0);
      return next;
    }
    case "daily": {
      // scheduleConfig: { hour: 9, minute: 0 }  (UTC)
      const hour = Number(scheduleConfig["hour"] ?? 9);
      const minute = Number(scheduleConfig["minute"] ?? 0);
      const candidate = new Date(from);
      candidate.setHours(hour, minute, 0, 0);
      if (candidate > from) return candidate;
      candidate.setDate(candidate.getDate() + 1);
      return candidate;
    }
    case "weekly": {
      // scheduleConfig: { dayOfWeek: 1 (Mon=1..Sun=7), hour: 9, minute: 0 }
      const targetDay = Number(scheduleConfig["dayOfWeek"] ?? 1);
      const hour = Number(scheduleConfig["hour"] ?? 9);
      const minute = Number(scheduleConfig["minute"] ?? 0);
      const curDay = from.getDay() === 0 ? 7 : from.getDay();
      const daysUntilThisWeek = targetDay - curDay;
      const candidate = new Date(from);
      candidate.setDate(candidate.getDate() + daysUntilThisWeek);
      candidate.setHours(hour, minute, 0, 0);
      if (candidate > from) return candidate;
      candidate.setDate(candidate.getDate() + 7);
      return candidate;
    }
  }
}

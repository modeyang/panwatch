import type { MarketCalendar } from "../../engine/src/ports.ts";

type CalendarData = { coverage: { from: string; to: string }; open_days: string[] };
const DAY = 86_400_000;
const OFFSET = 8 * 3_600_000;

export function createMarketCalendar(data: CalendarData): MarketCalendar & { isOpen(date: string): boolean | undefined; nextOpen(from: string): string | undefined; sessionOf(nowMs: number): "pre-open" | "continuous" | "lunch" | "closed" | "non-trading-day" | "calendar-uncovered" } {
  const days = new Set(data.open_days);
  const isOpen = (date: string) => date < data.coverage.from || date > data.coverage.to ? undefined : days.has(date);
  const nextOpen = (from: string) => {
    if (from < data.coverage.from || from > data.coverage.to) return undefined;
    let low = 0, high = data.open_days.length;
    while (low < high) { const mid = (low + high) >>> 1; if (data.open_days[mid] < from) low = mid + 1; else high = mid; }
    return data.open_days[low];
  };
  return {
    isOpen,
    nextOpen,
    sessionOf(nowMs) {
      const session = this.sessionAt(nowMs);
      if (session.reason === "closed" && isOpen(session.date) && nowMs < Date.parse(`${session.date}T09:30:00+08:00`)) return "pre-open";
      return session.reason;
    },
    sessionAt(nowMs) {
      const local = nowMs + OFFSET;
      const dayStart = Math.floor(local / DAY) * DAY - OFFSET;
      const date = new Date(local).toISOString().slice(0, 10);
      const open = isOpen(date);
      if (open === undefined) return { date, phase: "unknown", reason: "calendar-uncovered" };
      const minutes = (nowMs - dayStart) / 60_000;
      if (open && ((minutes >= 570 && minutes < 690) || (minutes >= 780 && minutes < 900))) {
        return { date, phase: "open", reason: "continuous", sessionStartMs: dayStart + (minutes < 690 ? 570 : 780) * 60_000 };
      }
      if (open && minutes < 570) return { date, phase: "closed", reason: "closed", nextOpenMs: dayStart + 570 * 60_000 };
      if (open && minutes >= 690 && minutes < 780) return { date, phase: "closed", reason: "lunch", nextOpenMs: dayStart + 780 * 60_000 };
      const tomorrow = new Date(local + DAY).toISOString().slice(0, 10);
      const next = nextOpen(tomorrow);
      if (!next) return { date, phase: "unknown", reason: "calendar-uncovered" };
      return { date, phase: "closed", reason: open ? "closed" : "non-trading-day", nextOpenMs: Date.parse(`${next}T09:30:00+08:00`) };
    },
  };
}

import type { Clock, MarketCalendar } from "./ports.ts";
import type { RefreshSummary } from "./quotes.ts";

const INTERVAL = 20_000;
export function createScheduler(clock: Clock, calendar: MarketCalendar, run: () => Promise<RefreshSummary>) {
  let active = false;
  let cancelAuto: (() => void) | undefined;
  let inFlight: Promise<RefreshSummary> | undefined;
  let allowedAt = -Infinity;
  let backoffMs = 0;
  let failures = 0;

  function refresh(): Promise<RefreshSummary> {
    if (inFlight) return inFlight;
    inFlight = new Promise<RefreshSummary>((resolve, reject) => {
      const execute = () => {
        Promise.resolve().then(run).then((result) => {
          if (result.results.some((item) => item.error === "rate-limited")) {
            backoffMs = Math.max(Math.min(INTERVAL * 2 ** failures++, 300_000), result.retryAfterMs ?? 0);
          } else {
            failures = 0;
            backoffMs = 0;
          }
          allowedAt = clock.nowMs() + (backoffMs || INTERVAL);
          resolve(result);
        }, (error) => {
          allowedAt = clock.nowMs() + INTERVAL;
          reject(error);
        });
      };
      const delay = allowedAt - clock.nowMs();
      if (delay > 0) clock.after(delay, execute); else execute();
    }).finally(() => { inFlight = undefined; });
    return inFlight;
  }
  function schedule() {
    if (!active) return;
    const session = calendar.sessionAt(clock.nowMs());
    if (session.phase === "unknown") return;
    const target = session.phase === "open" ? Math.max(clock.nowMs(), allowedAt) : session.nextOpenMs;
    if (target === undefined) return;
    cancelAuto = clock.after(Math.max(0, target - clock.nowMs()), () => {
      if (!active) return;
      if (calendar.sessionAt(clock.nowMs()).phase !== "open") return schedule();
      void refresh().catch(() => {}).finally(schedule);
    });
  }
  return {
    refresh,
    start() { if (!active) { active = true; schedule(); } },
    stop() { active = false; cancelAuto?.(); },
    status() {
      const session = calendar.sessionAt(clock.nowMs());
      return { autoRefresh: !active || session.phase === "unknown" ? "off" : session.phase === "open" ? "running" : "paused", reason: session.reason, date: session.date, nextOpenAt: session.nextOpenMs ?? null, backoffMs };
    },
  };
}

import assert from "node:assert/strict";
import test from "node:test";
import { createScheduler } from "./scheduler.ts";
import type { Clock, MarketCalendar } from "./ports.ts";
import type { RefreshSummary } from "./quotes.ts";

class FakeClock implements Clock {
  time = Date.parse("2026-12-01T10:00:00+08:00");
  timers = new Map<number, { at: number; task: () => void }>();
  serial = 0;
  nowMs = () => this.time;
  after(delay: number, task: () => void) { const id = ++this.serial; this.timers.set(id, { at: this.time + delay, task }); return () => this.timers.delete(id); }
  async advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      const next = [...this.timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      this.time = next[1].at; this.timers.delete(next[0]); next[1].task();
      await new Promise((resolve) => setImmediate(resolve));
    }
    this.time = end;
    await new Promise((resolve) => setImmediate(resolve));
  }
}
const calendarAt = (clock: FakeClock, phase: "open" | "closed" | "unknown" = "open"): MarketCalendar => ({
  isOpen: () => phase === "unknown" ? undefined : phase === "open",
  nextOpen: () => "2026-12-01",
  sessionOf: () => phase === "unknown" ? "calendar-uncovered" : phase === "open" ? "continuous" : "lunch",
  sessionAt: (now) => phase === "unknown" ? { date: "2027-01-04", phase, reason: "calendar-uncovered" } : phase === "closed" ? { date: "2026-12-01", phase, reason: "lunch", nextOpenMs: now + 90 * 60_000 } : { date: "2026-12-01", phase, reason: "continuous", sessionStartMs: now },
});
const summary = (error: RefreshSummary["results"][number]["error"] = null, retryAfterMs?: number): RefreshSummary => ({ atMs: 0, sourceId: "counting-fake", okCount: error ? 0 : 1, failedCount: error ? 1 : 0, results: [{ stockId: "SSE:600000", error }], ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });

test("连续交易时段 60 秒轮询 4 次，午休与未覆盖期间自动请求为零", async () => {
  for (const phase of ["open", "closed", "unknown"] as const) {
    const clock = new FakeClock(); let requests = 0;
    const scheduler = createScheduler(clock, calendarAt(clock, phase), async () => { requests++; return summary(); });
    scheduler.start(); await clock.advance(60_000);
    const autoRequests = requests;
    assert.equal(autoRequests, phase === "open" ? 4 : 0, `${phase} 自动行情请求=${autoRequests}`);
    if (phase === "unknown") {
      assert.equal(scheduler.status().reason, "calendar-uncovered");
      await scheduler.refresh();
      assert.equal(requests, 1, "日历未覆盖仍允许手动请求一次");
    }
    scheduler.stop();
  }
});

test("两个页面的手动刷新与同刻定时触发共享一个外部请求", async () => {
  const clock = new FakeClock(); let requests = 0;
  const scheduler = createScheduler(clock, calendarAt(clock), async () => { requests++; return summary(); });
  scheduler.start();
  const firstClient = scheduler.refresh();
  const secondClient = scheduler.refresh();
  await clock.advance(0);
  await Promise.all([firstClient, secondClient]);
  assert.equal(requests, 1);
  scheduler.stop();
});

test("429 按 20/40/80/160/300 秒退避，Retry-After 较大时采用它，成功后归零", async () => {
  const clock = new FakeClock(); let calls = 0;
  const scheduler = createScheduler(clock, calendarAt(clock), async () => {
    calls++;
    return calls <= 5 ? summary("rate-limited") : summary();
  });
  const backoffs = [];
  for (let i = 0; i < 5; i++) {
    await scheduler.refresh(); backoffs.push(scheduler.status().backoffMs);
    clock.time += scheduler.status().backoffMs;
  }
  assert.deepEqual(backoffs, [20_000, 40_000, 80_000, 160_000, 300_000]);
  await scheduler.refresh();
  assert.equal(scheduler.status().backoffMs, 0);
  assert.equal(calls, 6);

  const retryClock = new FakeClock();
  const retry = createScheduler(retryClock, calendarAt(retryClock), async () => summary("rate-limited", 60_000));
  await retry.refresh();
  assert.equal(retry.status().backoffMs, 60_000);
  retry.stop();
});

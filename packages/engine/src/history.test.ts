import assert from "node:assert/strict";
import test from "node:test";
import { createHistoryEngine } from "./history.ts";
import type { Bar, DateRange } from "./domain.ts";
import type { BarQuery, BarSource, BarStore, MarketCalendar } from "./ports.ts";

const id = "SSE:600519";
const DAY_MS = 86_400_000;
const addDays = (date: string, count: number) => new Date(Date.parse(`${date}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
// 2026-11-22 至 2026-12-01 的交易日；周末为 false，覆盖外为 undefined。
const openDays = new Set(["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01"]);
const calendar: MarketCalendar = {
  isOpen: (date) => date < "2026-11-22" || date > "2026-12-01" ? undefined : openDays.has(date),
  nextOpen: () => undefined,
  sessionOf: () => "closed",
  sessionAt: () => ({ date: "2026-12-01", phase: "closed", reason: "closed" }),
};
const bar = (tradeDate: string): Bar => ({ stockId: id, period: "1d", tradeDate, open: 100, high: 120, low: 90, close: 110, volumeShares: null, adjustment: "none", sourceId: "fake", fetchedAtMs: 1 });

function fakeStore(initial: DateRange[] = []) {
  const rows = new Map<string, Bar>();
  let coverage = initial.map((range) => ({ ...range }));
  for (const range of initial) for (let date = range.from; date <= range.to; date = addDays(date, 1)) if (openDays.has(date)) rows.set(date, bar(date));
  return {
    pruneBars() { return 0; },
    readBars(query: BarQuery) {
      return {
        bars: [...rows.values()].filter((value) => value.tradeDate >= query.from && value.tradeDate <= query.to).sort((a, b) => a.tradeDate.localeCompare(b.tradeDate)),
        coverage: coverage.filter((value) => value.to >= query.from && value.from <= query.to).map((value) => ({ ...value })),
      };
    },
    writeBars(bars: readonly Bar[], next?: { from: string; to: string }) {
      for (const value of bars) rows.set(value.tradeDate, value);
      if (!next) return;
      const all = [...coverage, { from: next.from, to: next.to }].sort((a, b) => a.from.localeCompare(b.from));
      coverage = [];
      for (const range of all) {
        const previous = coverage.at(-1);
        if (previous && range.from <= addDays(previous.to, 1)) previous.to = range.to > previous.to ? range.to : previous.to;
        else coverage.push({ ...range });
      }
    },
  } satisfies BarStore;
}

function setup(initial: DateRange[] | null, failing = false) {
  const store = fakeStore(initial ?? []);
  const calls: BarQuery[] = [];
  const source: BarSource = { sourceId: "fake", async fetchDailyBars(query) {
    calls.push(query);
    const bars = [...openDays].filter((date) => date >= query.from && date <= query.to).map(bar);
    return failing ? { ok: false, error: { kind: "unavailable" } } : { ok: true, value: { bars, coveredFrom: query.from, coveredThrough: query.to } };
  } };
  let now = Date.parse("2026-12-01T16:00:00+08:00");
  const history = createHistoryEngine({ store, source, calendar: { ...calendar, sessionAt: () => ({ date: "2026-12-01", phase: "closed", reason: "closed" }) }, now: () => now });
  return { calls, history, setTime: (time: string) => { now = Date.parse(time); } };
}

test("已覆盖窗口零请求，部分覆盖只请求缺口", async () => {
  const full = setup([{ from: "2026-11-22", to: "2026-12-01" }]);
  const covered = await full.history.getDailyBars(id, { days: 10 });
  assert.equal(covered.missing, null);
  assert.deepEqual(full.calls, []);
  const partial = setup([{ from: "2026-11-22", to: "2026-11-27" }]);
  const result = await partial.history.getDailyBars(id, { days: 10 });
  assert.equal(result.missing, null);
  assert.deepEqual(partial.calls, [{ stockId: id, from: "2026-11-28", to: "2026-12-01" }]);
});

test("多个缺口按区间分别请求，不重复请求已覆盖段", async () => {
  const item = setup([{ from: "2026-11-22", to: "2026-11-23" }, { from: "2026-11-27", to: "2026-11-28" }]);
  const result = await item.history.getDailyBars(id, { days: 10 });
  assert.equal(result.missing, null);
  assert.deepEqual(item.calls.map(({ from, to }) => [from, to]), [["2026-11-24", "2026-11-26"], ["2026-11-29", "2026-12-01"]]);
  assert.equal(item.calls.length, 2);
});

test("失败保留缓存及缺口，无缓存时明确不可用", async () => {
  const partial = setup([{ from: "2026-11-22", to: "2026-11-27" }], true);
  const kept = await partial.history.getDailyBars(id, { days: 10 });
  assert.equal(kept.bars.length, 5);
  assert.deepEqual(kept.missing, { from: "2026-11-28", to: "2026-12-01" });
  assert.equal(kept.unavailable, false);
  assert.deepEqual(partial.calls, [{ stockId: id, from: "2026-11-28", to: "2026-12-01" }]);
  const empty = setup(null, true);
  const none = await empty.history.getDailyBars(id, { days: 10 });
  assert.equal(none.unavailable, true);
  assert.deepEqual(empty.calls, [{ stockId: id, from: "2026-11-22", to: "2026-12-01" }]);
});

test("供应商漏掉交易日时不将区间错误标成已覆盖", async () => {
  const store = fakeStore();
  const source: BarSource = { sourceId: "fake", async fetchDailyBars(query) { return { ok: true, value: { bars: [bar("2026-11-30")], coveredFrom: query.from, coveredThrough: query.to } }; } };
  const history = createHistoryEngine({ store, source, calendar, now: () => Date.parse("2026-12-01T16:00:00+08:00") });
  const result = await history.getDailyBars(id, { days: 2 });
  assert.deepEqual(result.missing, { from: "2026-11-30", to: "2026-12-01" });
  assert.deepEqual(result.coverage, []);
});

test("收盘前排除当天，收盘后首次补齐当天", async () => {
  const item = setup([{ from: "2026-11-21", to: "2026-11-30" }]);
  item.setTime("2026-12-01T14:00:00+08:00");
  const before = await item.history.getDailyBars(id, { days: 10 });
  assert.deepEqual(item.calls, []);
  assert.ok(before.bars.every((value) => value.tradeDate < "2026-12-01"));
  item.setTime("2026-12-01T16:00:00+08:00");
  const after = await item.history.getDailyBars(id, { days: 10 });
  assert.deepEqual(item.calls, [{ stockId: id, from: "2026-12-01", to: "2026-12-01" }]);
  assert.ok(after.bars.some((value) => value.tradeDate === "2026-12-01"));
});

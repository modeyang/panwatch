import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createHistoryEngine } from "../../engine/src/history.ts";
import type { BarQuery, BarSource, MarketCalendar } from "../../engine/src/ports.ts";
import { openGroupStore } from "./store.ts";

const now = Date.parse("2026-12-01T16:00:00+08:00");
const date = (offset: number) => new Date(Date.parse("2026-12-01T00:00:00Z") + offset * 86_400_000).toISOString().slice(0, 10);
const bar = (stockId: string, tradeDate: string, sourceId = "a") => ({ stockId, period: "1d" as const, tradeDate, open: 100, high: 120, low: 90, close: 110, volumeShares: null, adjustment: "none" as const, sourceId, fetchedAtMs: now });

test("按上海自然日裁剪并同步收缩覆盖，重复执行幂等", () => {
  const store = openGroupStore(":memory:");
  try {
    const stockId = "SSE:600519";
    const cutoff = date(-729);
    store.writeBars([bar(stockId, date(-730)), bar(stockId, cutoff), bar(stockId, date(0))], { stockId, sourceId: "a", from: date(-730), to: date(0) });
    assert.equal(store.pruneBars(now), 1);
    assert.deepEqual(store.readBars({ stockId, from: date(-730), to: date(0) }, "a").coverage, [{ from: cutoff, to: date(0) }]);
    assert.deepEqual(store.readBars({ stockId, from: date(-730), to: date(0) }, "a").bars.map((item) => item.tradeDate), [cutoff, date(0)]);
    assert.equal(store.pruneBars(now), 0);
  } finally { store.close(); }
});

test("请求中切换来源后从新来源重新计算缺口", async () => {
  const store = openGroupStore(":memory:");
  const stockId = "SSE:600519";
  try {
    store.writeBars([bar(stockId, date(-1))], { stockId, sourceId: "a", from: date(-1), to: date(-1) });
    let active = "a";
    const calls: BarQuery[] = [];
    const source: BarSource = { get sourceId() { return active; }, async fetchDailyBars(query) {
      calls.push(query);
      active = "b";
      return { ok: true, value: { bars: [bar(stockId, query.from, "b"), ...(query.from === date(-1) ? [bar(stockId, date(0), "b")] : [])], coveredFrom: query.from, coveredThrough: query.to } };
    } };
    const calendar: MarketCalendar = { isOpen: () => true, nextOpen: () => undefined, sessionOf: () => "closed", sessionAt: () => ({ date: date(0), phase: "closed", reason: "closed" }) };
    const view = await createHistoryEngine({ store, source, calendar, now: () => now }).getDailyBars(stockId, { days: 2 });
    assert.deepEqual(calls.map(({ from, to }) => [from, to]), [[date(0), date(0)], [date(-1), date(0)]]);
    assert.equal(view.sourceId, "b");
    assert.equal(view.bars.length, 2);
    assert.ok(view.bars.every((item) => item.sourceId === "b"));
    assert.equal(view.missing, null);
  } finally { store.close(); }
});

test("全库逐根按日期裁剪，缺口重抓且来源独立", async () => {
  const dir = mkdtempSync(join(tmpdir(), "panwatch-prune-"));
  const path = join(dir, "test.sqlite");
  const store = openGroupStore(path);
  const db = new DatabaseSync(path);
  const stockId = "SSE:000000";
  try {
    db.exec("BEGIN");
    const insert = db.prepare("INSERT INTO bars VALUES (?, ?, 'none', 100, 120, 90, 110, NULL, 'a', ?)");
    const coverage = db.prepare("INSERT INTO bar_coverage VALUES (?, 'a', 'none', ?, ?)");
    for (let stock = 0; stock < 300; stock++) {
      const id = `SSE:${String(stock).padStart(6, "0")}`;
      for (let day = -99; day <= 0; day++) insert.run(id, date(day), now);
      coverage.run(id, date(-99), date(0));
    }
    insert.run("SSE:999999", date(-98), now);
    db.exec("COMMIT");
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM bars").get()?.n), 30001);
    assert.equal(store.pruneBars(now), 1);
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM bars").get()?.n), 30000);
    const query = { stockId, from: date(-99), to: date(0) };
    assert.deepEqual(store.readBars(query, "a").coverage, [{ from: date(-98), to: date(0) }]);
    assert.equal(store.pruneBars(now), 0);
    const calls: BarQuery[] = [];
    const source: BarSource = { sourceId: "a", async fetchDailyBars(q) { calls.push(q); return { ok: true, value: { bars: [bar(stockId, q.from)], coveredFrom: q.from, coveredThrough: q.to } }; } };
    const calendar: MarketCalendar = { isOpen: () => true, nextOpen: () => undefined, sessionOf: () => "closed", sessionAt: () => ({ date: date(0), phase: "closed", reason: "closed" }) };
    const history = createHistoryEngine({ store, source, calendar, now: () => now });
    const view = await history.getDailyBars(stockId, { days: 100 });
    assert.deepEqual(calls, [{ stockId, from: date(-99), to: date(-99) }]);
    assert.equal(view.sourceId, "a");
    assert.deepEqual(view.missing, { from: date(-99), to: date(-99) });
    const switched: BarSource = { sourceId: "b", async fetchDailyBars(q) { return { ok: true, value: { bars: Array.from({ length: 10 }, (_, i) => bar(stockId, date(-i), "b")), coveredFrom: q.from, coveredThrough: q.to } }; } };
    const switchedHistory = createHistoryEngine({ store, source: switched, calendar, now: () => now });
    const switchedView = await switchedHistory.getDailyBars(stockId, { days: 10 });
    assert.equal(switchedView.sourceId, "b");
    assert.equal(switchedView.bars.length, 10);
    assert.ok(switchedView.bars.every((item) => item.sourceId === "b"));
    assert.deepEqual(switchedView.coverage, [{ from: date(-9), to: date(0) }]);
    assert.equal(store.readBars(query, "a").bars.length, 99);
  } finally { db.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

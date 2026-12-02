import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openGroupStore } from "../../adapters/sqlite/store.ts";
import { createGroupEngine } from "./index.ts";
import { createAlertEngine } from "./alerts.ts";
import type { MarketCalendar } from "./ports.ts";
import type { Quote } from "./domain.ts";

const start = Date.UTC(2026, 11, 1, 5);
const calendar: MarketCalendar = { isOpen: () => true, nextOpen: () => undefined, sessionOf: () => "continuous", sessionAt: (now) => ({ date: "2026-12-01", phase: "open", reason: "continuous", sessionStartMs: now < start + 3_600_000 ? start : start + 3_600_000 }) };
function setup(path = ":memory:") {
  const store = openGroupStore(path);
  const groups = createGroupEngine(store);
  groups.addStock("default", "SSE", "600000");
  let now = start + 1000;
  const alerts = createAlertEngine(store, calendar, () => now);
  const sample = (value: number, at = now, overrides: Partial<Quote> = {}) => alerts.evaluate([{ stockId: "SSE:600000", last: value, changeBps: -50, asOfMs: at, receivedAtMs: now, sourceId: "fake", feedMode: "current", ...overrides }]);
  return { store, groups, alerts, sample, setTime: (value: number) => { now = value; } };
}
const input = { stockId: "SSE:600000", kind: "price" as const, direction: "up" as const, threshold: 100_000, enabled: true };

test("严格穿越、同时间戳忽略、回落后再穿越与唯一键去重", () => {
  const { store, alerts, sample, setTime } = setup();
  try {
    const rule = alerts.createRule(input); assert.ok(rule.ok);
    sample(99_900); assert.equal(alerts.listEvents().length, 0);
    sample(100_100); assert.equal(alerts.listEvents().length, 0);
    setTime(start + 2000); sample(100_000); assert.equal(alerts.listEvents().length, 1);
    setTime(start + 3000); sample(100_100); assert.equal(alerts.listEvents().length, 1);
    setTime(start + 4000); sample(99_900); assert.equal(alerts.listEvents().length, 1);
    setTime(start + 5000); sample(100_000); assert.equal(alerts.listEvents().length, 2);
    const event = alerts.listEvents()[0];
    const { id: _id, ...proposal } = event;
    store.saveAlertEvaluation([proposal], store.listAlertBaselines(), start + 5000);
    assert.equal(alerts.listEvents().length, 2);
    assert.deepEqual([event.observedValue, event.threshold, event.direction, event.sourceId, event.quoteAtMs], [100_000, 100_000, "up", "fake", start + 5000]);
  } finally { store.close(); }
});

test("取数失败保留基线，恢复后跨越阈值仍触发", () => {
  const { store, alerts, sample, setTime } = setup();
  try {
    assert.ok(alerts.createRule(input).ok);
    sample(99_900);
    const baseline = store.listAlertBaselines();
    setTime(start + 2000); alerts.evaluate([], [input.stockId]);
    assert.deepEqual(store.listAlertBaselines(), baseline);
    setTime(start + 3000); sample(100_000);
    assert.equal(alerts.listEvents().length, 1);
  } finally { store.close(); }
});

test("规则上限、负涨跌幅、启用约束和编辑版本", () => {
  const { store, groups, alerts } = setup();
  try {
    assert.deepEqual(alerts.createRule({ ...input, threshold: 0 }), { ok: false, error: "invalid-threshold" });
    assert.deepEqual(alerts.createRule({ ...input, threshold: -1 }), { ok: false, error: "invalid-threshold" });
    const negative = alerts.createRule({ ...input, kind: "changeBps", threshold: -100, direction: "down" }); assert.ok(negative.ok);
    for (let i = 0; i < 3; i++) assert.ok(alerts.createRule(input).ok);
    assert.deepEqual(alerts.createRule(input), { ok: false, error: "rule-limit" });
    const changed = alerts.updateRule(negative.value.id, { threshold: -200 }); assert.ok(changed.ok); assert.equal(changed.value.version, 2);
    groups.removeStock("default", input.stockId);
    assert.deepEqual(alerts.updateRule(negative.value.id, { enabled: true }), { ok: false, error: "stock-not-watched" });
    assert.equal(alerts.listRules().find((rule) => rule.id === negative.value.id)?.enabled, false);
  } finally { store.close(); }
});

test("负涨跌幅下穿以及删除分组清理基线", () => {
  const { store, groups, alerts, sample, setTime } = setup();
  try {
    const other = groups.createGroup("研究组"); assert.ok(other.ok);
    groups.addStock(other.value.id, "SZSE", "000001");
    const rule = alerts.createRule({ stockId: "SZSE:000001", kind: "changeBps", direction: "down", threshold: -100, enabled: true }); assert.ok(rule.ok);
    const quote = { stockId: "SZSE:000001", last: 100_000, changeBps: -99, asOfMs: start + 1000, receivedAtMs: start + 1000, sourceId: "fake", feedMode: "current" as const };
    alerts.evaluate([quote]); setTime(start + 2000);
    alerts.evaluate([{ ...quote, changeBps: -100, asOfMs: start + 2000 }]);
    assert.equal(alerts.listEvents().length, 1); assert.equal(alerts.listEvents()[0].direction, "down");
    assert.ok(groups.deleteGroup(other.value.id).ok);
    assert.equal(store.listAlertBaselines().length, 0); assert.equal(alerts.listRules()[0].enabled, false); assert.equal(alerts.listEvents().length, 1);
    sample(99_900);
  } finally { store.close(); }
});

test("失效行情、来源切换、交易段切换和重启均重新建立基线", () => {
  const dir = mkdtempSync(join(tmpdir(), "panwatch-alert-")); const path = join(dir, "db.sqlite");
  let fixture = setup(path);
  try {
    const { alerts, sample, setTime } = fixture;
    const rule = alerts.createRule(input); assert.ok(rule.ok);
    sample(99_900); setTime(start + 2000); sample(100_000, start + 2000, { feedMode: "unknown" });
    setTime(start + 3000); sample(100_000); assert.equal(alerts.listEvents().length, 1);
    setTime(start + 4000); sample(99_900, start + 4000, { sourceId: "other" });
    setTime(start + 5000); sample(100_000, start + 5000, { sourceId: "fake" }); assert.equal(alerts.listEvents().length, 1);
    setTime(start + 3_600_000); sample(99_900); setTime(start + 3_601_000); sample(100_000); assert.equal(alerts.listEvents().length, 2);
    fixture.store.close();
    fixture = setup(path);
    assert.equal(fixture.alerts.listRules().length, 1); assert.equal(fixture.alerts.listEvents().length, 2);
    fixture.sample(100_000); assert.equal(fixture.alerts.listEvents().length, 2);
    assert.equal(fixture.alerts.deleteRule(rule.value.id), true); assert.equal(fixture.alerts.listEvents().length, 2);
  } finally { fixture.store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("删除最后归属事务回滚及历史保留", () => {
  const dir = mkdtempSync(join(tmpdir(), "panwatch-alert-")); const path = join(dir, "db.sqlite");
  const { store, groups, alerts, sample, setTime } = setup(path);
  const db = new DatabaseSync(path);
  try {
    const rule = alerts.createRule(input); assert.ok(rule.ok);
    sample(99_900); setTime(start + 2000); sample(100_000);
    db.exec("CREATE TRIGGER fail_disable BEFORE UPDATE ON alert_rules BEGIN SELECT RAISE(ABORT, 'failure'); END");
    assert.throws(() => groups.removeStock("default", input.stockId));
    assert.equal(groups.listStocks().length, 1); assert.equal(alerts.listRules()[0].enabled, true); assert.equal(store.listAlertBaselines().length, 1);
    db.exec("DROP TRIGGER fail_disable");
    assert.ok(groups.removeStock("default", input.stockId).ok);
    assert.equal(alerts.listRules()[0].enabled, false); assert.equal(store.listAlertBaselines().length, 0); assert.equal(alerts.listEvents().length, 1);
  } finally { db.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("事件写入失败时回滚报价和事件并清理基线", () => {
  const dir = mkdtempSync(join(tmpdir(), "panwatch-alert-")); const path = join(dir, "db.sqlite");
  const { store, alerts, sample, setTime } = setup(path); const db = new DatabaseSync(path);
  try {
    assert.ok(alerts.createRule(input).ok);
    sample(99_900);
    db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON alert_events BEGIN SELECT RAISE(ABORT, 'failure'); END");
    setTime(start + 2000);
    assert.throws(() => {
      try { store.transaction(() => { store.saveQuote({ stockId: input.stockId, last: 100_000, changeBps: 0, asOfMs: start + 2000, receivedAtMs: start + 2000, sourceId: 'fake', feedMode: 'current' }); sample(100_000); }); }
      catch (error) { alerts.clearBaselines(); throw error; }
    });
    assert.equal(store.listQuotes().length, 0); assert.equal(alerts.listEvents().length, 0); assert.equal(store.listAlertBaselines().length, 0);
    db.exec("DROP TRIGGER fail_event");
    setTime(start + 3000); sample(100_000); assert.equal(alerts.listEvents().length, 0);
  } finally { db.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("延时与未知口径参与穿越，事件保留口径并按原唯一键去重", () => {
  for (const feedMode of ["unknown", "delayed"] as const) {
    const { store, alerts, sample, setTime } = setup();
    try {
      assert.ok(alerts.createRule(input).ok);
      setTime(start + 120_000); sample(99_900, start + 1000, { feedMode });
      setTime(start + 121_000); sample(100_000, start + 2000, { feedMode });
      const [event] = alerts.listEvents();
      assert.equal(alerts.listEvents().length, 1); assert.equal(event.feedMode, feedMode);
      const { id: _id, ...proposal } = event;
      store.saveAlertEvaluation([{ ...proposal, feedMode: "current" }], store.listAlertBaselines(), start + 121_000);
      assert.equal(alerts.listEvents().length, 1); assert.equal(alerts.listEvents()[0].feedMode, feedMode);
    } finally { store.close(); }
  }
});

test("跨交易段旧报价清除基线，后续报价重新建立基线", () => {
  const { store, alerts, sample, setTime } = setup();
  try {
    assert.ok(alerts.createRule(input).ok);
    sample(99_900, start + 1000, { feedMode: "delayed" });
    setTime(start + 3_600_000); sample(100_000, start + 2000, { feedMode: "delayed" });
    assert.equal(alerts.listEvents().length, 0); assert.equal(store.listAlertBaselines().length, 0);
    setTime(start + 3_601_000); sample(100_000, undefined, { feedMode: "delayed" });
    assert.equal(alerts.listEvents().length, 0); assert.equal(store.listAlertBaselines()[0].value, 100_000);
    setTime(start + 3_602_000); sample(99_900, undefined, { feedMode: "delayed" });
    setTime(start + 3_603_000); sample(100_000, undefined, { feedMode: "delayed" });
    assert.equal(alerts.listEvents().length, 1);
  } finally { store.close(); }
});

test("午休前后不跨交易段误报，午后重新穿越才触发", () => {
  const store = openGroupStore(":memory:"); const groups = createGroupEngine(store);
  groups.addStock("default", "SSE", "600000");
  let now = start + 1000;
  const lunchCalendar: MarketCalendar = { ...calendar, sessionAt: (at) => at < start + 2000 ? { date: "2026-12-01", phase: "open", reason: "continuous", sessionStartMs: start } : at < start + 3000 ? { date: "2026-12-01", phase: "closed", reason: "lunch" } : { date: "2026-12-01", phase: "open", reason: "continuous", sessionStartMs: start + 3000 } };
  const alerts = createAlertEngine(store, lunchCalendar, () => now);
  const sample = (last: number) => alerts.evaluate([{ stockId: input.stockId, last, changeBps: 0, asOfMs: now, receivedAtMs: now, sourceId: "fake", feedMode: "current" }]);
  try {
    assert.ok(alerts.createRule(input).ok);
    sample(99_900); now = start + 2000; sample(100_000);
    now = start + 3000; sample(100_000); assert.equal(alerts.listEvents().length, 0);
    now = start + 4000; sample(99_900); now = start + 5000; sample(100_000);
    assert.equal(alerts.listEvents().length, 1);
  } finally { store.close(); }
});

test("乱序报价不推进基线，后续有效报价仍可穿越", () => {
  const { store, alerts, sample, setTime } = setup();
  try {
    assert.ok(alerts.createRule(input).ok);
    setTime(start + 2000); sample(99_900);
    const baseline = store.listAlertBaselines();
    setTime(start + 3000); sample(100_100, start + 1000);
    assert.deepEqual(store.listAlertBaselines(), baseline); assert.equal(alerts.listEvents().length, 0);
    setTime(start + 4000); sample(100_000);
    assert.equal(alerts.listEvents().length, 1);
  } finally { store.close(); }
});

test("时间未知清除基线，下一有效样本建基线后才能触发", () => {
  const { store, alerts, sample, setTime } = setup();
  try {
    assert.ok(alerts.createRule(input).ok);
    sample(99_900);
    setTime(start + 2000); sample(100_000, undefined, { asOfMs: null, feedMode: "unknown" });
    assert.equal(alerts.listEvents().length, 0); assert.equal(store.listAlertBaselines().length, 0);
    setTime(start + 3000); sample(100_000); assert.equal(alerts.listEvents().length, 0);
    setTime(start + 4000); sample(99_900);
    setTime(start + 5000); sample(100_000); assert.equal(alerts.listEvents().length, 1);
  } finally { store.close(); }
});

test("旧事件表迁移保留历史并标记口径未知", () => {
  const dir = mkdtempSync(join(tmpdir(), "panwatch-migration-")); const path = join(dir, "db.sqlite");
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE alert_events (id INTEGER PRIMARY KEY AUTOINCREMENT, rule_id TEXT NOT NULL, rule_version INTEGER NOT NULL, stock_id TEXT NOT NULL, kind TEXT NOT NULL, quote_at_ms INTEGER NOT NULL, observed_value INTEGER NOT NULL, threshold INTEGER NOT NULL, direction TEXT NOT NULL, source_id TEXT NOT NULL, created_at_ms INTEGER NOT NULL, UNIQUE (rule_id, rule_version, source_id, quote_at_ms)) STRICT;
    INSERT INTO alert_events (rule_id, rule_version, stock_id, kind, quote_at_ms, observed_value, threshold, direction, source_id, created_at_ms) VALUES ('r', 1, 'SSE:600000', 'price', 1, 100, 100, 'up', 'fake', 1)`);
  db.close();
  const store = openGroupStore(path);
  try { assert.equal(store.listAlertEvents(10)[0].feedMode, "unknown"); }
  finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("事件按 90 天和一万条裁剪且重复执行幂等", () => {
  const { store } = setup();
  try {
    const now = Date.now();
    const events = Array.from({ length: 10002 }, (_, i) => ({ ruleId: "r", ruleVersion: 1, stockId: input.stockId, kind: "price" as const, quoteAtMs: i, observedValue: 100_000, threshold: 100_000, direction: "up" as const, sourceId: "fake", feedMode: "current" as const, createdAtMs: i === 0 ? now - 91 * 86_400_000 : now }));
    store.saveAlertEvaluation(events, [], now);
    assert.equal(store.listAlertEvents(20000).length, 10_000);
    assert.equal(store.pruneAlertEvents(now), 0);
    assert.equal(store.listAlertEvents(100)[0].quoteAtMs, 10001);
  } finally { store.close(); }
});

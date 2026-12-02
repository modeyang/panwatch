import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openGroupStore } from "../../../packages/adapters/sqlite/store.ts";
import { createGroupEngine } from "../../../packages/engine/src/index.ts";
import { createAlertEngine } from "../../../packages/engine/src/alerts.ts";
import { createQuoteEngine } from "../../../packages/engine/src/quotes.ts";
import { createScheduler } from "../../../packages/engine/src/scheduler.ts";
import type { MarketCalendar } from "../../../packages/engine/src/ports.ts";
import { createHttpServer } from "./http.ts";

test("页面展示并清除提醒降级提示", () => {
  const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const render = html.slice(html.indexOf("    function renderAlerts(state) {"), html.indexOf("    alertForm.addEventListener", html.indexOf("    function renderAlerts(state) {")));
  const elements = new Map<string, { textContent: string; hidden: boolean; replaceChildren(): void }>();
  const document = { querySelector(id: string) { if (!elements.has(id)) elements.set(id, { textContent: "", hidden: false, replaceChildren() {} }); return elements.get(id)!; }, createElement() { return { textContent: "" }; } };
  const select = { value: "", options: [] as { textContent: string }[], disabled: false, replaceChildren() { this.options = []; }, append(option: { textContent: string }) { this.options.push(option); } };
  const button = { disabled: false };
  const alertForm = { elements: { stockId: select }, querySelector() { return button; } };
  const context = { document, alertForm };
  runInNewContext(`${render}\nrenderAlerts({ stocks: [], alertDegraded: true });`, context);
  assert.match(document.querySelector("#alert-degraded").textContent, /提醒降级/);
  assert.equal(select.options[0].textContent, "请先添加标的");
  assert.equal(select.disabled, true);
  assert.equal(button.disabled, true);
  assert.equal(document.querySelector("#alert-empty").hidden, false);
  runInNewContext(`${render}\nrenderAlerts({ stocks: [], alertDegraded: false });`, context);
  assert.equal(document.querySelector("#alert-degraded").textContent, "");
});

test("提交失败回滚并显示降级，恢复后重新建基线再触发", async () => {
  const dir = mkdtempSync(join(tmpdir(), "panwatch-commit-"));
  const path = join(dir, "db.sqlite");
  const store = openGroupStore(path);
  const db = new DatabaseSync(path);
  const groups = createGroupEngine(store);
  groups.addStock("default", "SSE", "600000");
  let now = Date.UTC(2026, 11, 1, 5, 0, 1), price = 99_900;
  const start = now - 1000;
  const calendar: MarketCalendar = { isOpen: () => true, nextOpen: () => undefined, sessionOf: () => "continuous", sessionAt: () => ({ date: "2026-12-01", phase: "open", reason: "continuous", sessionStartMs: start }) };
  const alerts = createAlertEngine(store, calendar, () => now);
  const quotes = createQuoteEngine({ store, calendar, now: () => now, commitRound: (work) => store.transaction(work), evaluate: alerts.evaluate, clearBaselines: alerts.clearBaselines, source: { sourceId: "fake", async fetchQuotes() { const stock = store.listStocks()[0]; return new Map([[stock.id, { ok: true as const, value: { stock, quote: { stockId: stock.id, last: price, changeBps: 0, asOfMs: now, receivedAtMs: now, sourceId: "fake", feedMode: "current" as const } } }]]); } } });
  const server = createHttpServer(groups, quotes, undefined, undefined, alerts);
  try {
    assert.ok(alerts.createRule({ stockId: "SSE:600000", kind: "price", direction: "up", threshold: 100_000, enabled: true }).ok);
    await quotes.refresh();
    db.exec("CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED); CREATE TRIGGER fail_commit AFTER INSERT ON alert_events BEGIN INSERT INTO child VALUES (1); END");
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    now += 1000; price = 100_000;
    await assert.rejects(quotes.refresh());
    assert.equal(alerts.listEvents().length, 0); assert.equal(store.listAlertBaselines().length, 0);
    assert.equal(store.listQuotes()[0].last, 99_900);
    const failed = await (await fetch(base + "/api/state")).json() as { alertDegraded: boolean };
    assert.equal(failed.alertDegraded, true);
    db.exec("DROP TRIGGER fail_commit");
    now += 1000; await quotes.refresh();
    assert.equal(alerts.listEvents().length, 0); assert.equal(store.listAlertBaselines()[0].value, 100_000);
    const recovered = await (await fetch(base + "/api/state")).json() as { alertDegraded: boolean };
    assert.equal(recovered.alertDegraded, false);
    now += 1000; price = 99_900; await quotes.refresh();
    now += 1000; price = 100_000; await quotes.refresh();
    assert.equal(alerts.listEvents().length, 1);
  } finally { if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve())); db.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("报价刷新遇到乱序样本时丢弃样本且保留提醒基线", async () => {
  const store = openGroupStore(":memory:"); const groups = createGroupEngine(store);
  groups.addStock("default", "SSE", "600000");
  let now = Date.UTC(2026, 11, 1, 5, 0, 2), at = now, price = 99_900;
  const start = now - 2000;
  const calendar: MarketCalendar = { isOpen: () => true, nextOpen: () => undefined, sessionOf: () => "continuous", sessionAt: () => ({ date: "2026-12-01", phase: "open", reason: "continuous", sessionStartMs: start }) };
  const alerts = createAlertEngine(store, calendar, () => now);
  const quotes = createQuoteEngine({ store, calendar, now: () => now, commitRound: (work) => store.transaction(work), evaluate: alerts.evaluate, clearBaselines: alerts.clearBaselines, source: { sourceId: "fake", async fetchQuotes() { const stock = store.listStocks()[0]; return new Map([[stock.id, { ok: true as const, value: { stock, quote: { stockId: stock.id, last: price, changeBps: 0, asOfMs: at, receivedAtMs: now, sourceId: "fake", feedMode: "current" as const } } }]]); } } });
  try {
    assert.ok(alerts.createRule({ stockId: "SSE:600000", kind: "price", direction: "up", threshold: 100_000, enabled: true }).ok);
    await quotes.refresh(); const baseline = store.listAlertBaselines();
    now += 1000; at -= 1000; price = 100_100; await quotes.refresh();
    assert.deepEqual(store.listAlertBaselines(), baseline); assert.equal(alerts.listEvents().length, 0);
    now += 1000; at = now; price = 100_000; await quotes.refresh();
    assert.equal(alerts.listEvents().length, 1);
  } finally { store.close(); }
});

test("HTTP 规则操作和无页面时调度评估后读取历史", async () => {
  const store = openGroupStore(":memory:");
  const groups = createGroupEngine(store);
  groups.addStock("default", "SSE", "600000");
  let now = Date.UTC(2026, 11, 1, 5, 0, 1);
  const start = now - 1000;
  const calendar: MarketCalendar = { isOpen: () => true, nextOpen: () => undefined, sessionOf: () => "continuous", sessionAt: () => ({ date: "2026-12-01", phase: "open", reason: "continuous", sessionStartMs: start }) };
  const tasks: { at: number; run: () => void; cancelled: boolean }[] = [];
  const clock = { nowMs: () => now, after(delay: number, run: () => void) { const task = { at: now + delay, run, cancelled: false }; tasks.push(task); return () => { task.cancelled = true; }; } };
  let price = 99_900;
  const alerts = createAlertEngine(store, calendar, () => now);
  const quotes = createQuoteEngine({ store, calendar, now: () => now, commitRound: (work) => store.transaction(work), evaluate: alerts.evaluate, clearBaselines: alerts.clearBaselines, source: { sourceId: "fake", async fetchQuotes() { const stock = store.listStocks()[0]; return new Map([[stock.id, { ok: true as const, value: { stock, quote: { stockId: stock.id, last: price, changeBps: -30, asOfMs: now, receivedAtMs: now, sourceId: "fake", feedMode: "unknown" as const } } }]]); } } });
  const scheduler = createScheduler(clock, calendar, () => quotes.refresh());
  const server = createHttpServer(groups, quotes, scheduler, undefined, alerts);
  try {
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    const write = (path: string, method: string, body?: object, origin = base) => fetch(base + path, { method, headers: { Origin: origin, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const rule = { stockId: "SSE:600000", kind: "price", direction: "up", threshold: 100_000, enabled: true };
    assert.equal((await write("/api/alerts/rules", "POST", rule, "https://evil.example")).status, 403);
    assert.equal((await write("/api/alerts/rules", "POST", { ...rule, threshold: 0 })).status, 400);
    assert.equal((await write("/api/alerts/rules", "POST", { ...rule, stockId: "SSE:600001" })).status, 409);
    const created = await write("/api/alerts/rules", "POST", rule); assert.equal(created.status, 201);
    const { id } = await created.json() as { id: string };
    scheduler.start();
    tasks.shift()!.run(); await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(alerts.listEvents().length, 0);
    price = 100_000; now += 20_000;
    tasks.shift()!.run(); await new Promise<void>((resolve) => setImmediate(resolve));
    const events = await (await fetch(base + "/api/alerts/events?limit=100")).json() as { ruleId: string; feedMode: string; quoteAtMs: number }[];
    assert.equal(events.length, 1); assert.equal(events[0].ruleId, id);
    assert.equal(events[0].feedMode, "unknown"); assert.equal(events[0].quoteAtMs, now);
    assert.equal((await write(`/api/alerts/rules/${id}`, "DELETE")).status, 204);
    const after = await (await fetch(base + "/api/alerts/events")).json() as unknown[];
    assert.equal(after.length, 1);
    const state = await (await fetch(base + "/api/state")).json() as { alertEvents: unknown[] };
    assert.equal(state.alertEvents.length, 1);
  } finally { scheduler.stop(); await new Promise<void>((resolve) => server.close(() => resolve())); store.close(); }
});

import assert from "node:assert/strict";
import test from "node:test";
import type { QuoteOutcome, Stock } from "./domain.ts";
import type { QuoteStore, StoredQuote } from "./ports.ts";
import { createQuoteEngine, quoteStatus, sessionAt } from "./quotes.ts";

// 2026-12-01 14:16:36 北京时间（周二，交易时段）。
const Q = Date.UTC(2026, 11, 1, 6, 16, 36);
const stock = (id: string, name: string | null = null, status: Stock["status"] = "pending"): Stock => ({
  id,
  exchange: id.startsWith("SSE") ? "SSE" : "SZSE",
  code: id.split(":")[1],
  name,
  status,
});
const stored = (stockId: string, last = 102_000, overrides: Partial<StoredQuote> = {}): StoredQuote => ({
  stockId,
  last,
  changeBps: -29,
  asOfMs: Q - 2_000,
  receivedAtMs: Q,
  sourceId: "fake",
  feedMode: "current",
  ...overrides,
});
const ok = (target: Stock, quote: StoredQuote): QuoteOutcome => ({ ok: true, value: { stock: target, quote } });
const fail = (kind: "timeout" | "rate-limited" | "unavailable" | "bad-payload" | "unsupported"): QuoteOutcome => ({ ok: false, error: { kind } });

function fakeStore(stocks: Stock[], quotes: StoredQuote[] = []) {
  const stockMap = new Map(stocks.map((item) => [item.id, item]));
  const quoteMap = new Map(quotes.map((item) => [item.stockId, item]));
  const updated: Stock[] = [];
  const store: QuoteStore = {
    listStocks: () => [...stockMap.values()],
    listQuotes: () => [...quoteMap.values()],
    saveQuote: (quote) => { quoteMap.set(quote.stockId, quote); },
    updateStock: (item) => { stockMap.set(item.id, item); updated.push(item); return true; },
  };
  return { store, quoteMap, updated };
}

const engineWith = (stocks: Stock[], outcomes: Map<string, QuoteOutcome>, quotes: StoredQuote[] = []) => {
  const fake = fakeStore(stocks, quotes);
  const engine = createQuoteEngine({ store: fake.store, source: { sourceId: "fake", fetchQuotes: async () => outcomes }, now: () => Q });
  return { engine, ...fake };
};

test("fresh sample overwrites the quote and completes the name once", async () => {
  const target = stock("SSE:600000");
  const named = { ...target, name: "浦发银行", status: "active" as const };
  const { engine, quoteMap, updated } = engineWith([target], new Map([["SSE:600000", ok(named, stored("SSE:600000"))]]));
  const summary = await engine.refresh();
  assert.deepEqual([summary.okCount, summary.failedCount, summary.results], [1, 0, [{ stockId: "SSE:600000", error: null }]]);
  assert.equal(quoteMap.get("SSE:600000")?.last, 102_000);
  assert.deepEqual(updated.map((item) => [item.name, item.status]), [["浦发银行", "active"]]);
  const view = engine.state()[0];
  assert.deepEqual([view.name, view.status, view.lastError, view.quote?.status], ["浦发银行", "active", null, "fresh"]);

  const second = await engine.refresh();
  assert.equal(second.okCount, 1);
  assert.equal(updated.length, 1);
});

test("failure keeps the last good quote and reports the failure kind", async () => {
  const target = stock("SSE:600000", "浦发银行", "active");
  const { engine, quoteMap } = engineWith([target], new Map([["SSE:600000", fail("rate-limited")]]), [stored("SSE:600000", 100_000)]);
  const summary = await engine.refresh();
  assert.deepEqual([summary.okCount, summary.failedCount], [0, 1]);
  assert.equal(quoteMap.get("SSE:600000")?.last, 100_000);
  assert.equal(engine.state()[0].quote?.last, 100_000);
  assert.equal(engine.state()[0].lastError, "rate-limited");
});

test("a stock that never succeeded shows no quote, not zero", async () => {
  const { engine } = engineWith([stock("SSE:600000")], new Map([["SSE:600000", fail("timeout")]]));
  const summary = await engine.refresh();
  assert.deepEqual([summary.okCount, summary.failedCount], [0, 1]);
  assert.deepEqual(engine.state()[0].quote, null);
  assert.equal(engine.state()[0].lastError, "timeout");
});

test("partial failure of one round does not disturb the other stocks", async () => {
  const a = stock("SSE:600000", "浦发银行", "active");
  const b = stock("SZSE:300750", "宁德时代", "active");
  const { engine, quoteMap } = engineWith(
    [a, b],
    new Map<string, QuoteOutcome>([
      ["SSE:600000", ok(a, stored("SSE:600000", 111_100))],
      ["SZSE:300750", fail("bad-payload")],
    ]),
    [stored("SZSE:300750", 200_000)],
  );
  const summary = await engine.refresh();
  assert.deepEqual(summary.results, [
    { stockId: "SSE:600000", error: null },
    { stockId: "SZSE:300750", error: "bad-payload" },
  ]);
  assert.equal(quoteMap.get("SSE:600000")?.last, 111_100);
  assert.equal(quoteMap.get("SZSE:300750")?.last, 200_000);
});

test("unsupported marks the stock invalid and keeps its history", async () => {
  const target = stock("SSE:600000", "浦发银行", "active");
  const { engine, quoteMap, updated } = engineWith([target], new Map([["SSE:600000", fail("unsupported")]]), [stored("SSE:600000", 100_000)]);
  await engine.refresh();
  assert.deepEqual(updated.map((item) => item.status), ["invalid"]);
  assert.equal(quoteMap.get("SSE:600000")?.last, 100_000);
  assert.equal(engine.state()[0].lastError, "unsupported");
});

test("older supplier time or an empty price never overwrites a good sample", async () => {
  const target = stock("SSE:600000", "浦发银行", "active");
  const previous = stored("SSE:600000", 100_000, { asOfMs: Q - 1_000 });
  for (const candidate of [stored("SSE:600000", 999_999, { asOfMs: Q - 5_000 }), stored("SSE:600000", 999_999, { asOfMs: null })]) {
    const { engine, quoteMap } = engineWith([target], new Map([["SSE:600000", ok(target, candidate)]]), [previous]);
    await engine.refresh();
    assert.equal(quoteMap.get("SSE:600000")?.last, 100_000);
    assert.equal(engine.state()[0].lastError, "bad-payload");
  }
  const empty = stored("SSE:600000", 0);
  const { engine, quoteMap } = engineWith([target], new Map([["SSE:600000", ok(target, { ...empty, last: null })]]), [previous]);
  await engine.refresh();
  assert.equal(quoteMap.get("SSE:600000")?.last, 100_000);
});

test("a source that throws fails the whole round without touching stored values", async () => {
  const target = stock("SSE:600000", "浦发银行", "active");
  const fake = fakeStore([target], [stored("SSE:600000", 100_000)]);
  const engine = createQuoteEngine({ store: fake.store, source: { sourceId: "fake", fetchQuotes: async () => { throw new Error("boom"); } }, now: () => Q });
  const summary = await engine.refresh();
  assert.deepEqual([summary.okCount, summary.failedCount], [0, 1]);
  assert.equal(fake.quoteMap.get("SSE:600000")?.last, 100_000);
  assert.equal(engine.state()[0].lastError, "bad-payload");
});

test("quote status separates freshness, feed mode and closed session", () => {
  const base = stored("SSE:600000");
  assert.equal(quoteStatus(base, Q), "fresh");
  assert.equal(quoteStatus(base, Q + 61_000), "stale");
  assert.equal(quoteStatus(base, Q + 5 * 3_600_000), "closed");
  assert.equal(quoteStatus({ ...base, feedMode: "unknown" }, Q), "fresh");
  assert.equal(quoteStatus({ ...base, feedMode: "delayed" }, Q), "fresh");
  assert.equal(quoteStatus({ ...base, asOfMs: Q + 1 }, Q), "stale");
  assert.equal(quoteStatus({ ...base, asOfMs: Q - 60_000 }, Q), "fresh");
  assert.equal(quoteStatus({ ...base, asOfMs: Q - 60_001 }, Q), "stale");
  assert.equal(quoteStatus({ ...base, asOfMs: null }, Q), "stale");
  // 时间早于当前交易段（13:00 起算）。
  assert.equal(quoteStatus({ ...base, asOfMs: Date.UTC(2026, 11, 1, 1, 20) }, Q), "stale");
  // 午休与周末按 closed。
  assert.equal(quoteStatus(base, Date.UTC(2026, 11, 1, 4, 0)), "closed");
  assert.equal(quoteStatus(base, Date.UTC(2026, 11, 5, 2, 0)), "closed");
  assert.equal(sessionAt(Q).phase, "open");
  assert.equal(sessionAt(Date.UTC(2026, 11, 1, 1, 30)).phase, "open");
});

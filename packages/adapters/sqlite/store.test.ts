import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openGroupStore } from "./store.ts";

test("latest quote and completed name survive a process restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "panwatch-store-"));
  const path = join(dir, "test.sqlite");
  try {
    let store = openGroupStore(path);
    store.createGroup("默认分组", "default");
    store.addStock("default", { id: "SSE:600000", exchange: "SSE", code: "600000", name: null, status: "pending" });
    store.saveQuote({ stockId: "SSE:600000", last: 102_000, changeBps: -29, asOfMs: 1_796_105_796_000, receivedAtMs: 1_796_105_798_000, sourceId: "eastmoney", feedMode: "unknown" });
    assert.equal(store.updateStock({ id: "SSE:600000", exchange: "SSE", code: "600000", name: "浦发银行", status: "active" }), true);
    // 新值覆盖旧值，只保留每股最新一笔。
    store.saveQuote({ stockId: "SSE:600000", last: 103_000, changeBps: -10, asOfMs: 1_796_105_800_000, receivedAtMs: 1_796_105_802_000, sourceId: "eastmoney", feedMode: "delayed" });
    store.close();

    store = openGroupStore(path);
    assert.deepEqual(store.listQuotes(), [{ stockId: "SSE:600000", last: 103_000, changeBps: -10, asOfMs: 1_796_105_800_000, receivedAtMs: 1_796_105_802_000, sourceId: "eastmoney", feedMode: "delayed" }]);
    assert.deepEqual(store.listStocks(), [{ id: "SSE:600000", exchange: "SSE", code: "600000", name: "浦发银行", status: "active" }]);

    // 移除自选后报价随标的一起清理。
    assert.equal(store.removeStock("default", "SSE:600000"), true);
    assert.deepEqual(store.listQuotes(), []);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bars and coverage survive restart and stay isolated by source", () => {
  const dir = mkdtempSync(join(tmpdir(), "panwatch-bars-"));
  const path = join(dir, "test.sqlite");
  const storedBar = { stockId: "SSE:600000", period: "1d" as const, tradeDate: "2026-11-30", open: 1_000, high: 3_000, low: 900, close: 2_000, volumeShares: null, adjustment: "none" as const, sourceId: "eastmoney", fetchedAtMs: 1 };
  try {
    let store = openGroupStore(path);
    store.writeBars([storedBar], { stockId: "SSE:600000", sourceId: "eastmoney", from: "2026-11-01", to: "2026-11-30" });
    store.close();
    store = openGroupStore(path);
    assert.deepEqual(store.readBars({ stockId: "SSE:600000", from: "2026-11-01", to: "2026-11-30" }, "eastmoney"), { bars: [storedBar], coverage: [{ from: "2026-11-01", to: "2026-11-30" }] });
    assert.deepEqual(store.readBars({ stockId: "SSE:600000", from: "2026-11-01", to: "2026-11-30" }, "tencent"), { bars: [], coverage: [] });
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

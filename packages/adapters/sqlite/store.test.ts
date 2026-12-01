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

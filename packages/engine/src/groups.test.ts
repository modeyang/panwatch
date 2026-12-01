import assert from "node:assert/strict";
import test from "node:test";
import { createGroupEngine } from "./index.ts";
import type { Stock, WatchGroup } from "./domain.ts";
import type { GroupStore } from "./ports.ts";

function createFakeStore(initial: WatchGroup[] = []): GroupStore {
  const groups = new Map(initial.map((group) => [group.id, group]));
  const stocks = new Map<string, Stock>();
  return {
    listGroups: () => [...groups.values()],
    listStocks: () => [...stocks.values()],
    addStock: (groupId, stock) => {
      if (!stocks.has(stock.id)) stocks.set(stock.id, stock);
      const group = groups.get(groupId)!;
      groups.set(groupId, { ...group, orderedStockIds: [...group.orderedStockIds, stock.id] });
    },
    removeStock: (groupId, stockId) => {
      const group = groups.get(groupId);
      if (!group || !group.orderedStockIds.includes(stockId)) return false;
      groups.set(groupId, { ...group, orderedStockIds: group.orderedStockIds.filter((id) => id !== stockId) });
      if (![...groups.values()].some((item) => item.orderedStockIds.includes(stockId))) stocks.delete(stockId);
      return true;
    },
    createGroup: (name, id = `group-${groups.size}`) => {
      const group = { id, name, orderedStockIds: [], isDefault: id === "default" };
      groups.set(id, group);
      return group;
    },
    renameGroup: (id, name) => {
      const group = groups.get(id);
      if (!group) return false;
      groups.set(id, { ...group, name });
      return true;
    },
    deleteGroup: (id) => {
      const deleted = groups.delete(id);
      for (const stockId of stocks.keys()) {
        if (![...groups.values()].some((group) => group.orderedStockIds.includes(stockId))) stocks.delete(stockId);
      }
      return deleted;
    },
  };
}

test("creates the default group when storage is empty", () => {
  const engine = createGroupEngine(createFakeStore());
  assert.deepEqual(engine.listGroups(), [{ id: "default", name: "默认分组", orderedStockIds: [], isDefault: true }]);
});

test("default group cannot be deleted and regular groups can", () => {
  const engine = createGroupEngine(createFakeStore());
  assert.deepEqual(engine.deleteGroup("default"), { ok: false, error: "default-group" });
  const created = engine.createGroup("研究组");
  assert.equal(created.ok, true);
  if (created.ok) assert.deepEqual(engine.deleteGroup(created.value.id), { ok: true, value: undefined });
});

test("renames the default group, validates names and preserves state on failure", () => {
  const engine = createGroupEngine(createFakeStore());
  const renamed = engine.renameGroup("default", "  新名称  ");
  assert.deepEqual(renamed, { ok: true, value: { id: "default", name: "新名称", orderedStockIds: [], isDefault: true } });
  const before = engine.listGroups();
  assert.deepEqual(engine.renameGroup("missing", "名称"), { ok: false, error: "not-found" });
  assert.deepEqual(engine.renameGroup("default", "   "), { ok: false, error: "invalid-name" });
  assert.deepEqual(engine.renameGroup("default", "a".repeat(101)), { ok: false, error: "invalid-name" });
  assert.deepEqual(engine.listGroups(), before);
});

test("deleting a group leaves other group stock associations intact", () => {
  const shared = "SSE:600000";
  const engine = createGroupEngine(createFakeStore([
    { id: "default", name: "默认分组", orderedStockIds: [shared], isDefault: true },
    { id: "other", name: "研究组", orderedStockIds: [shared, "SZSE:000001"], isDefault: false },
  ]));
  assert.equal(engine.deleteGroup("other").ok, true);
  assert.deepEqual(engine.listGroups(), [{ id: "default", name: "默认分组", orderedStockIds: [shared], isDefault: true }]);
});

test("rejects an eleventh group without changing state", () => {
  const engine = createGroupEngine(createFakeStore([
    { id: "default", name: "默认分组", orderedStockIds: ["SSE:600000"], isDefault: true },
  ]));
  for (let i = 0; i < 9; i++) assert.equal(engine.createGroup(`分组${i}`).ok, true);
  const before = engine.listGroups();
  assert.deepEqual(engine.createGroup("超限"), { ok: false, error: "group-limit" });
  assert.equal(before.length, 10);
  assert.deepEqual(engine.listGroups(), before);
});

test("adds a stock to the selected group", () => {
  const engine = createGroupEngine(createFakeStore());
  assert.deepEqual(engine.addStock("default", "SSE", "600000"), {
    ok: true, value: { id: "SSE:600000", exchange: "SSE", code: "600000", name: null, status: "pending" },
  });
  assert.deepEqual(engine.listGroups()[0].orderedStockIds, ["SSE:600000"]);
});

test("same-group duplicate is rejected without changing state", () => {
  const engine = createGroupEngine(createFakeStore());
  engine.addStock("default", "SSE", "600000");
  const before = engine.listGroups();
  assert.deepEqual(engine.addStock("default", "SSE", "600000"), { ok: false, error: "duplicate-in-group" });
  assert.deepEqual(engine.listGroups(), before);
  assert.equal(engine.listStocks().length, 1);
});

test("allows a stock in multiple groups while counting it once", () => {
  const engine = createGroupEngine(createFakeStore());
  const second = engine.createGroup("研究组");
  assert.equal(second.ok, true);
  if (!second.ok) throw new Error("创建测试分组失败");
  assert.equal(engine.addStock("default", "SSE", "600000").ok, true);
  assert.equal(engine.addStock(second.value.id, "SSE", "600000").ok, true);
  assert.equal(engine.listStocks().length, 1);
  assert.deepEqual(engine.listGroups().map((group) => group.orderedStockIds), [["SSE:600000"], ["SSE:600000"]]);
});

test("removing from one group preserves another association", () => {
  const engine = createGroupEngine(createFakeStore());
  const second = engine.createGroup("研究组");
  if (!second.ok) throw new Error("创建测试分组失败");
  engine.addStock("default", "SSE", "600000");
  engine.addStock(second.value.id, "SSE", "600000");
  assert.deepEqual(engine.removeStock("default", "SSE:600000"), { ok: true, value: undefined });
  assert.deepEqual(engine.listGroups().map((group) => group.orderedStockIds), [[], ["SSE:600000"]]);
  assert.equal(engine.listStocks().length, 1);
});

test("rejects a 51st unique stock without changing state", () => {
  const engine = createGroupEngine(createFakeStore());
  for (let i = 0; i < 50; i++) assert.equal(engine.addStock("default", "SSE", String(100000 + i)).ok, true);
  const groupsBefore = engine.listGroups();
  const stocksBefore = engine.listStocks();
  assert.deepEqual(engine.addStock("default", "SZSE", "000001"), { ok: false, error: "stock-limit" });
  assert.deepEqual(engine.listGroups(), groupsBefore);
  assert.deepEqual(engine.listStocks(), stocksBefore);
});

test("preserves a leading zero in the stock code", () => {
  const engine = createGroupEngine(createFakeStore());
  const result = engine.addStock("default", "SZSE", "000001");
  assert.equal(result.ok && result.value.code, "000001");
  assert.equal(result.ok && result.value.id, "SZSE:000001");
});

test("validates the group, exchange, and six-digit stock code", () => {
  const engine = createGroupEngine(createFakeStore());
  assert.deepEqual(engine.addStock("missing", "SSE", "600000"), { ok: false, error: "not-group" });
  assert.deepEqual(engine.addStock("default", "HKEX" as never, "600000"), { ok: false, error: "invalid-code" });
  assert.deepEqual(engine.addStock("default", "SSE", "60000"), { ok: false, error: "invalid-code" });
  assert.deepEqual(engine.removeStock("missing", "SSE:600000"), { ok: false, error: "not-group" });
  assert.deepEqual(engine.removeStock("default", "SSE:600000"), { ok: false, error: "not-stock" });
});

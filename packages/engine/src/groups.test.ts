import assert from "node:assert/strict";
import test from "node:test";
import { createGroupEngine } from "./index.ts";
import type { WatchGroup } from "./domain.ts";
import type { GroupStore } from "./ports.ts";

function createFakeStore(initial: WatchGroup[] = []): GroupStore {
  const groups = new Map(initial.map((group) => [group.id, group]));
  return {
    listGroups: () => [...groups.values()],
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
    deleteGroup: (id) => groups.delete(id),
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

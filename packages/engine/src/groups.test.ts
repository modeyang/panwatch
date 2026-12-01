import assert from "node:assert/strict";
import test from "node:test";
import { createGroupEngine } from "./index.ts";
import type { WatchGroup } from "./domain.ts";
import type { GroupStore } from "./ports.ts";

function createFakeStore(): GroupStore {
  const groups = new Map<string, WatchGroup>();
  return {
    listGroups: () => [...groups.values()],
    createGroup: (name, id = `group-${groups.size}`) => {
      const group = { id, name, orderedStockIds: [], isDefault: id === "default" };
      groups.set(id, group);
      return group;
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

test("rejects an eleventh group without changing state", () => {
  const engine = createGroupEngine(createFakeStore());
  for (let i = 0; i < 9; i++) assert.equal(engine.createGroup(`分组${i}`).ok, true);
  assert.deepEqual(engine.createGroup("超限"), { ok: false, error: "group-limit" });
  assert.equal(engine.listGroups().length, 10);
});

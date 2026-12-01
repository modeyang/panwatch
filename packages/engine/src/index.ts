import { DEFAULT_GROUP_ID, DEFAULT_GROUP_NAME, type GroupError, type Result, type WatchGroup } from "./domain.ts";
import type { GroupStore } from "./ports.ts";

export function createGroupEngine(store: GroupStore) {
  if (!store.listGroups().some((group) => group.id === DEFAULT_GROUP_ID)) {
    store.createGroup(DEFAULT_GROUP_NAME, DEFAULT_GROUP_ID);
  }

  return {
    listGroups: () => store.listGroups(),
    createGroup(name: string): Result<WatchGroup, GroupError> {
      const normalized = name.trim();
      if (!normalized || normalized.length > 100) return { ok: false, error: "invalid-name" };
      if (store.listGroups().length >= 10) return { ok: false, error: "group-limit" };
      return { ok: true, value: store.createGroup(normalized) };
    },
    renameGroup(id: string, name: string): Result<WatchGroup, GroupError> {
      const normalized = name.trim();
      if (!normalized || normalized.length > 100) return { ok: false, error: "invalid-name" };
      const group = store.listGroups().find((item) => item.id === id);
      if (!group || !store.renameGroup(id, normalized)) return { ok: false, error: "not-found" };
      return { ok: true, value: { ...group, name: normalized } };
    },
    deleteGroup(id: string): Result<void, GroupError> {
      if (id === DEFAULT_GROUP_ID) return { ok: false, error: "default-group" };
      if (!store.deleteGroup(id)) return { ok: false, error: "not-found" };
      return { ok: true, value: undefined };
    },
  };
}

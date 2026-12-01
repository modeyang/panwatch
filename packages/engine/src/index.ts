import { DEFAULT_GROUP_ID, DEFAULT_GROUP_NAME, isStockCode, isStockExchange, type GroupError, type Result, type Stock, type StockError, type StockExchange, type WatchGroup } from "./domain.ts";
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
    listStocks: () => store.listStocks(),
    addStock(groupId: string, exchange: StockExchange, code: string): Result<Stock, StockError> {
      const group = store.listGroups().find((item) => item.id === groupId);
      if (!group) return { ok: false, error: "not-group" };
      if (!isStockExchange(exchange) || !isStockCode(code)) return { ok: false, error: "invalid-code" };
      const id = `${exchange}:${code}`;
      if (group.orderedStockIds.includes(id)) return { ok: false, error: "duplicate-in-group" };
      const stocks = store.listStocks();
      const existing = stocks.find((stock) => stock.id === id);
      if (!existing && stocks.length >= 50) return { ok: false, error: "stock-limit" };
      const stock = existing ?? { id, exchange, code, name: null, status: "pending" as const };
      store.addStock(groupId, stock);
      return { ok: true, value: stock };
    },
    removeStock(groupId: string, stockId: string): Result<void, StockError> {
      if (!store.listGroups().some((group) => group.id === groupId)) return { ok: false, error: "not-group" };
      if (!store.removeStock(groupId, stockId)) return { ok: false, error: "not-stock" };
      return { ok: true, value: undefined };
    },
  };
}

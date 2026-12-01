import type { Stock, WatchGroup } from "./domain.ts";

export interface GroupStore {
  listGroups(): WatchGroup[];
  createGroup(name: string, id?: string): WatchGroup;
  renameGroup(id: string, name: string): boolean;
  deleteGroup(id: string): boolean;
  listStocks(): Stock[];
  addStock(groupId: string, stock: Stock): void;
  removeStock(groupId: string, stockId: string): boolean;
}

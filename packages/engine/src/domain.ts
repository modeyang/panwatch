export const DEFAULT_GROUP_ID = "default";
export const DEFAULT_GROUP_NAME = "默认分组";

export type StockExchange = "SSE" | "SZSE";
export type StockStatus = "pending" | "active" | "invalid";

export interface Stock {
  id: string;
  exchange: StockExchange;
  code: string;
  name: string | null;
  status: StockStatus;
}

export interface WatchGroup {
  id: string;
  name: string;
  orderedStockIds: readonly string[];
  isDefault: boolean;
}

export type GroupError = "invalid-name" | "group-limit" | "not-found" | "default-group";
export type StockError = "not-group" | "not-stock" | "duplicate-in-group" | "stock-limit" | "invalid-code";
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

export function isStockExchange(value: unknown): value is StockExchange {
  return value === "SSE" || value === "SZSE";
}

export function isStockCode(value: string): boolean {
  return /^\d{6}$/.test(value);
}

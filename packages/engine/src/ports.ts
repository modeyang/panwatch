import type { Quote, QuoteOutcome, Stock, WatchGroup } from "./domain.ts";

export interface GroupStore {
  listGroups(): WatchGroup[];
  createGroup(name: string, id?: string): WatchGroup;
  renameGroup(id: string, name: string): boolean;
  deleteGroup(id: string): boolean;
  listStocks(): Stock[];
  addStock(groupId: string, stock: Stock): void;
  removeStock(groupId: string, stockId: string): boolean;
}

// 落盘的报价快照与领域类型同构；status 由引擎按时钟与行情时间现算，不存派生状态。
export type StoredQuote = Quote;

export interface QuoteStore {
  listStocks(): Stock[];
  listQuotes(): StoredQuote[];
  saveQuote(quote: StoredQuote): void;
  updateStock(stock: Stock): boolean;
}

export interface QuoteSource {
  readonly sourceId: string;
  fetchQuotes(ids: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, QuoteOutcome>>;
}

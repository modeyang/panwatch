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

export type FeedMode = "current" | "delayed" | "unknown";
export type QuoteStatus = "fresh" | "stale" | "unavailable" | "closed";
export type FetchIssueKind = "timeout" | "rate-limited" | "unavailable" | "bad-payload" | "unsupported";

export interface FetchIssue {
  kind: FetchIssueKind;
  retryAfterMs?: number;
}

// 价格万分之一元、涨跌幅基点的安全整数；缺值保持 null，禁止补零。
export interface Quote {
  stockId: string;
  last: number | null;
  changeBps: number | null;
  asOfMs: number | null;
  receivedAtMs: number;
  sourceId: string;
  feedMode: FeedMode;
}

export interface AlertRule {
  id: string;
  version: number;
  stockId: string;
  kind: "price" | "changeBps";
  direction: "up" | "down";
  threshold: number;
  enabled: boolean;
}

export interface AlertBaseline {
  ruleId: string;
  version: number;
  value: number;
  asOfMs: number;
  sourceId: string;
  sessionStartMs: number;
}

export interface AlertEvent {
  id: number;
  ruleId: string;
  ruleVersion: number;
  stockId: string;
  kind: AlertRule["kind"];
  quoteAtMs: number;
  observedValue: number;
  threshold: number;
  direction: AlertRule["direction"];
  sourceId: string;
  feedMode: FeedMode;
  createdAtMs: number;
}

export interface Bar {
  stockId: string;
  period: "1d";
  tradeDate: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeShares: number | null;
  adjustment: "none";
  sourceId: string;
  fetchedAtMs: number;
}

export interface DateRange {
  from: string;
  to: string;
}

export type GroupError = "invalid-name" | "group-limit" | "not-found" | "default-group";
export type StockError = "not-group" | "not-stock" | "duplicate-in-group" | "stock-limit" | "invalid-code";
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };
export type QuoteOutcome = Result<{ stock: Stock; quote: Quote }, FetchIssue>;

export function isStockExchange(value: unknown): value is StockExchange {
  return value === "SSE" || value === "SZSE";
}

export function isStockCode(value: string): boolean {
  return /^\d{6}$/.test(value);
}

import type { AlertBaseline, AlertEvent, AlertRule, Bar, DateRange, FetchIssue, Quote, QuoteOutcome, Result, Stock, WatchGroup } from "./domain.ts";

export interface AlertStore {
  listStocks(): Stock[];
  listRules(): AlertRule[];
  createRule(input: Omit<AlertRule, "id" | "version">): AlertRule;
  updateRule(rule: AlertRule): void;
  deleteRule(id: string): boolean;
  listAlertEvents(limit: number): AlertEvent[];
  listAlertBaselines(): AlertBaseline[];
  saveAlertEvaluation(events: readonly Omit<AlertEvent, "id">[], baselines: readonly AlertBaseline[], nowMs: number): void;
  clearAlertBaselines(): void;
  pruneAlertEvents(nowMs: number): number;
}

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

export interface Clock {
  nowMs(): number;
  after(delayMs: number, task: () => void): () => void;
}

export interface MarketCalendar {
  isOpen(date: string): boolean | undefined;
  nextOpen(from: string): string | undefined;
  sessionOf(nowMs: number): "pre-open" | "continuous" | "lunch" | "closed" | "non-trading-day" | "calendar-uncovered";
  sessionAt(nowMs: number): { date: string; phase: "open" | "closed" | "unknown"; reason: "continuous" | "lunch" | "closed" | "non-trading-day" | "calendar-uncovered"; sessionStartMs?: number; nextOpenMs?: number };
}

export interface BarQuery {
  stockId: string;
  from: string;
  to: string;
}

export interface BarSource {
  readonly sourceId: string;
  fetchDailyBars(query: BarQuery, signal: AbortSignal): Promise<Result<{ bars: readonly Bar[]; coveredFrom: string; coveredThrough: string; issues?: readonly FetchIssue[] }, FetchIssue>>;
}

export interface BarStore {
  readBars(query: BarQuery, sourceId: string): { bars: Bar[]; coverage: DateRange[] };
  writeBars(bars: readonly Bar[], coverage?: { stockId: string; sourceId: string; from: string; to: string }): void;
  pruneBars(nowMs: number): number;
}

export interface QuoteSource {
  readonly sourceId: string;
  fetchQuotes(ids: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, QuoteOutcome>>;
}

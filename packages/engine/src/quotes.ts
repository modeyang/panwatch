import type { FetchIssueKind, QuoteOutcome, QuoteStatus, Stock } from "./domain.ts";
import type { MarketCalendar, QuoteSource, QuoteStore, StoredQuote } from "./ports.ts";

// 契约文档：开市且供应商时间与本地时间差在 0–60 秒内才具备 fresh 时间条件。
export const FRESH_WINDOW_MS = 60_000;
export const ROUND_TIMEOUT_MS = 8_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const SESSIONS = [
  [9 * 60 + 30, 11 * 60 + 30],
  [13 * 60, 15 * 60],
] as const;

// 只按上海时间的工作日交易时段判开收市；#6 的交易日历落地前，法定节假日会被误判为 open。
export function sessionAt(nowMs: number): { phase: "open" | "closed"; sessionStartMs: number } {
  const local = nowMs + SHANGHAI_OFFSET_MS;
  const dayMs = ((local % 86_400_000) + 86_400_000) % 86_400_000;
  const minutes = dayMs / 60_000;
  const weekday = new Date(local).getUTCDay();
  const window = SESSIONS.find(([start, end]) => minutes >= start && minutes < end);
  if (weekday === 0 || weekday === 6 || !window) return { phase: "closed", sessionStartMs: -Infinity };
  return { phase: "open", sessionStartMs: local - dayMs + window[0] * 60_000 - SHANGHAI_OFFSET_MS };
}

export function quoteStatus(quote: StoredQuote, nowMs: number, calendar?: MarketCalendar): QuoteStatus {
  const session = calendar ? calendar.sessionAt(nowMs) : sessionAt(nowMs);
  if (session.phase === "closed") return "closed";
  if (session.phase === "unknown") return "stale";
  // 口径未知或延时线路不冒充当前价。
  if (quote.feedMode !== "current" || quote.asOfMs === null) return "stale";
  const age = nowMs - quote.asOfMs;
  if (age < 0 || age > FRESH_WINDOW_MS || quote.asOfMs < (session.sessionStartMs ?? Infinity)) return "stale";
  return "fresh";
}

export interface QuoteView extends StoredQuote {
  status: QuoteStatus;
}

export interface StockQuoteView extends Stock {
  quote: QuoteView | null;
  lastError: FetchIssueKind | null;
}

export interface RefreshSummary {
  atMs: number;
  sourceId: string;
  okCount: number;
  failedCount: number;
  results: { stockId: string; error: FetchIssueKind | null }[];
  retryAfterMs?: number;
}

// 成功才覆盖：无有效价、时间倒退、缺项都只返回失败类别，旧报价与名称保持不变。
function applyOutcome(store: QuoteStore, stock: Stock, outcome: QuoteOutcome | undefined, previous: StoredQuote | undefined): FetchIssueKind | null {
  if (!outcome) return "bad-payload";
  if (!outcome.ok) {
    if (outcome.error.kind === "unsupported" && stock.status !== "invalid") store.updateStock({ ...stock, status: "invalid" });
    return outcome.error.kind;
  }
  const { stock: remote, quote } = outcome.value;
  const lastAsOf = previous?.asOfMs ?? null;
  if (quote.last === null || (lastAsOf !== null && (quote.asOfMs === null || quote.asOfMs < lastAsOf))) return "bad-payload";
  if (lastAsOf !== null && quote.asOfMs === lastAsOf && previous?.sourceId === quote.sourceId) return null;
  store.saveQuote({ ...quote, stockId: stock.id });
  if (stock.status !== "active" || !stock.name) {
    store.updateStock({ ...stock, name: stock.name ?? remote.name, status: stock.status === "invalid" ? "invalid" : "active" });
  }
  return null;
}

export function createQuoteEngine(options: { store: QuoteStore; source: QuoteSource; now?: () => number; calendar?: MarketCalendar; commitRound?: (work: () => void) => void; evaluate?: (quotes: StoredQuote[], failed: string[]) => void; clearBaselines?: () => void }) {
  const { store, source, now = Date.now, calendar, commitRound = (work) => work(), evaluate, clearBaselines } = options;
  // 失败类别只反映最近一轮，不落盘：重启后旧的失败没有解释价值。
  const lastError = new Map<string, FetchIssueKind>();
  let alertDegraded = false;

  return {
    alertDegraded: () => alertDegraded,
    state(): StockQuoteView[] {
      const quotes = new Map(store.listQuotes().map((quote) => [quote.stockId, quote]));
      const at = now();
      return store.listStocks().map((stock) => {
        const stored = quotes.get(stock.id);
        return {
          ...stock,
          quote: stored ? { ...stored, status: quoteStatus(stored, at, calendar) } : null,
          lastError: lastError.get(stock.id) ?? null,
        };
      });
    },
    async refresh(): Promise<RefreshSummary> {
      const stocks = store.listStocks();
      const summary: RefreshSummary = { atMs: now(), sourceId: source.sourceId, okCount: 0, failedCount: 0, results: [] };
      if (stocks.length === 0) return summary;

      let outcomes: ReadonlyMap<string, QuoteOutcome>;
      try {
        outcomes = await source.fetchQuotes(stocks.map((stock) => stock.id), AbortSignal.timeout(ROUND_TIMEOUT_MS));
      } catch {
        // 适配器整体抛错按整轮失败处理，不覆盖任何旧值。
        outcomes = new Map();
      }

      for (const outcome of outcomes.values()) {
        if (!outcome.ok && outcome.error.kind === "rate-limited" && outcome.error.retryAfterMs !== undefined) {
          summary.retryAfterMs = Math.max(summary.retryAfterMs ?? 0, outcome.error.retryAfterMs);
        }
      }
      try {
        commitRound(() => {
          const previous = new Map(store.listQuotes().map((quote) => [quote.stockId, quote]));
          const watched = new Set(store.listStocks().map((stock) => stock.id));
          for (const stock of stocks) {
            if (!watched.has(stock.id)) continue;
            const error = applyOutcome(store, stock, outcomes.get(stock.id), previous.get(stock.id));
            if (error) {
              lastError.set(stock.id, error);
              summary.failedCount += 1;
            } else {
              lastError.delete(stock.id);
              summary.okCount += 1;
            }
            summary.results.push({ stockId: stock.id, error });
          }
          evaluate?.(store.listQuotes(), summary.results.filter((item) => {
            if (!item.error) return false;
            const outcome = outcomes.get(item.stockId);
            const oldAt = previous.get(item.stockId)?.asOfMs;
            return !(outcome?.ok && outcome.value.quote.last !== null && outcome.value.quote.asOfMs !== null && oldAt != null && outcome.value.quote.asOfMs < oldAt);
          }).map((item) => item.stockId));
        });
        alertDegraded = false;
      } catch (error) { alertDegraded = true; clearBaselines?.(); throw error; }
      return summary;
    },
  };
}

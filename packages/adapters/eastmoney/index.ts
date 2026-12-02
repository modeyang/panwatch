import type { Bar, FeedMode, FetchIssue, Quote, QuoteOutcome, Result, Stock, StockExchange } from "../../engine/src/domain.ts";
import type { BarQuery, BarSource, QuoteSource } from "../../engine/src/ports.ts";

const DEFAULT_BASE_URL = "https://push2.eastmoney.com/api/qt/ulist.np/get";
const QUOTE_BASE_URLS = [DEFAULT_BASE_URL, "https://push2delay2.eastmoney.com/api/qt/ulist.np/get", "https://push2delay.eastmoney.com/api/qt/ulist.np/get"];
const HEADERS = { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", Referer: "https://quote.eastmoney.com/" };

function networkIssue(error: unknown): FetchIssue {
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) return { kind: "timeout" };
  const cause = error instanceof Error ? error.cause as { code?: string } | undefined : undefined;
  return cause && ["UND_ERR_SOCKET", "ECONNRESET"].includes(cause.code ?? "") ? { kind: "unavailable", httpStatus: "empty-reply" } as FetchIssue : { kind: "unavailable" };
}
// 契约文档：扩展按每批 80 个 secids 分片；81 项实测未截断，但上游硬上限未确证，仍按 80 保守分片。
const BATCH_SIZE = 80;
// 契约文档：取证请求间隔至少 1.05 秒；429 的 Retry-After 与限流阈值未确证。
const MIN_INTERVAL_MS = 1_050;
const FIELDS = "f12,f13,f14,f2,f3,f124";
const KLINE_BASE_URL = "https://push2his.eastmoney.com/api/qt/stock/kline/get";
const KLINE_FIELDS1 = "f1,f2,f3,f4,f5,f6";
const KLINE_FIELDS2 = "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61";
const DAY_MS = 86_400_000;

export interface EastmoneyQuoteOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  batchSize?: number;
  minIntervalMs?: number;
  requestTimeoutMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function secidOf(id: string): string | null {
  const [exchange, code] = id.split(":");
  if ((exchange !== "SSE" && exchange !== "SZSE") || !/^\d{6}$/.test(code ?? "")) return null;
  return `${exchange === "SSE" ? 1 : 0}.${code}`;
}

// 万分之一元 / 基点：非数字或超出安全整数一律当缺失，禁止补零。
function scaled(value: unknown, factor: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const result = Math.round(value * factor);
  return Number.isSafeInteger(result) ? result : null;
}

function retryAfterMs(value: string | null): number | undefined {
  const seconds = Number(value);
  return value && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1_000 : undefined;
}

function issueOfStatus(status: number, header: (name: string) => string | null): FetchIssue {
  if (status === 429) return { kind: "rate-limited", retryAfterMs: retryAfterMs(header("retry-after")) };
  return { kind: "unavailable" };
}

function parseItem(item: Record<string, unknown>, id: string, receivedAtMs: number, sourceId: string, feedMode: FeedMode): Quote | null {
  const last = scaled(item.f2, 10_000);
  if (last === null || last <= 0) return null;
  const asOfMs = typeof item.f124 === "number" && Number.isFinite(item.f124) && item.f124 > 0 ? item.f124 * 1_000 : null;
  return { stockId: id, last, changeBps: scaled(item.f3, 100), asOfMs, receivedAtMs, sourceId, feedMode };
}

export interface EastmoneyBarOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  minIntervalMs?: number;
  requestTimeoutMs?: number;
  now?: () => number;
}

export function createEastmoneyBarSource(options: EastmoneyBarOptions = {}): BarSource {
  const sourceId = "eastmoney";
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let lastStartMs = -Infinity;
  let queue: Promise<unknown> = Promise.resolve();

  return {
    sourceId,
    async fetchDailyBars(query: BarQuery, signal: AbortSignal): Promise<Result<{ bars: readonly Bar[]; coveredFrom: string; coveredThrough: string }, FetchIssue>> {
      if (validTradeDate(query.from) && validTradeDate(query.to)) {
        const start = Date.parse(`${query.from}T00:00:00Z`);
        const end = Date.parse(`${query.to}T00:00:00Z`);
        if (end - start >= 1_999 * DAY_MS) {
          const bars: Bar[] = [];
          for (let from = start; from <= end; from += 1_999 * DAY_MS) {
            const part = await this.fetchDailyBars({ stockId: query.stockId, from: new Date(from).toISOString().slice(0, 10), to: new Date(Math.min(end, from + 1_998 * DAY_MS)).toISOString().slice(0, 10) }, signal);
            if (!part.ok) return part;
            bars.push(...part.value.bars);
          }
          return { ok: true, value: { bars, coveredFrom: query.from, coveredThrough: query.to } };
        }
      }
      const task = queue.then(async () => {
        const [exchange, code] = query.stockId.split(":");
        if ((exchange !== "SSE" && exchange !== "SZSE") || !/^\d{6}$/.test(code ?? "") || !validTradeDate(query.from) || !validTradeDate(query.to) || query.from > query.to) {
          return { ok: false, error: { kind: "unsupported" } } as const;
        }
        const span = Math.floor((Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`)) / DAY_MS) + 1;
        const lmt = Math.min(1_999, span);
        const url = new URL(options.baseUrl ?? KLINE_BASE_URL);
        url.search = new URLSearchParams({ secid: `${exchange === "SSE" ? 1 : 0}.${code}`, klt: "101", fqt: "0", end: query.to.replaceAll("-", ""), iscca: "1", fields1: KLINE_FIELDS1, fields2: KLINE_FIELDS2, forcect: "1", lmt: String(lmt) }).toString();
        const wait = (options.minIntervalMs ?? MIN_INTERVAL_MS) - (now() - lastStartMs);
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        lastStartMs = now();
        const fetchedAtMs = now();
        let response: Response;
        try {
          response = await doFetch(url, { headers: HEADERS, signal: AbortSignal.any([signal, AbortSignal.timeout(options.requestTimeoutMs ?? 5_000)]) });
        } catch (error) {
          return { ok: false, error: networkIssue(error) } as const;
        }
        if (response.status !== 200) return { ok: false, error: issueOfStatus(response.status, (name) => response.headers.get(name)) } as const;
        let text: string;
        try { text = await response.text(); } catch (error) { return { ok: false, error: networkIssue(error) } as const; }
        if (!text.trim()) return { ok: false, error: { kind: "unavailable", httpStatus: "empty-reply" } as FetchIssue } as const;
        let payload: unknown;
        try { payload = JSON.parse(text); } catch { return { ok: false, error: { kind: "bad-payload" } } as const; }
        if (!payload || typeof payload !== "object" || !("rc" in payload) || payload.rc !== 0) return { ok: false, error: { kind: "unavailable" } } as const;
        const data = "data" in payload ? payload.data : null;
        const klines = data && typeof data === "object" && "klines" in data ? data.klines : null;
        if (!Array.isArray(klines) || klines.length === 0) return { ok: false, error: { kind: "bad-payload" } } as const;
        const bars: Bar[] = [];
        const issues: FetchIssue[] = [];
        for (const line of klines) {
          if (typeof line !== "string") { issues.push({ kind: "bad-payload" }); continue; }
          const fields = line.split(",");
          if (validTradeDate(fields[0]) && (fields[0] < query.from || fields[0] > query.to)) continue;
          const priceFields = fields.slice(1, 5);
          const prices = priceFields.map((value) => Number(value) * 10_000);
          if (fields.length < 9 || !validTradeDate(fields[0]) || priceFields.some((value) => value.trim() === "") || prices.some((value) => !Number.isFinite(value) || !Number.isSafeInteger(Math.round(value)))) {
            issues.push({ kind: "bad-payload" });
            continue;
          }
          const [open, close, high, low] = prices.map(Math.round);
          if (low > Math.min(open, close) || high < Math.max(open, close)) { issues.push({ kind: "bad-payload" }); continue; }
          bars.push({ stockId: query.stockId, period: "1d", tradeDate: fields[0], open, high, low, close, volumeShares: null, adjustment: "none", sourceId, fetchedAtMs });
        }
        if (bars.length === 0) return { ok: false, error: { kind: "bad-payload" } } as const;
        return { ok: true, value: { bars, coveredFrom: query.from, coveredThrough: query.to, ...(issues.length ? { issues } : {}) } } as const;
      });
      queue = task.catch(() => undefined);
      return task;
    },
  };
}

function validTradeDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function createEastmoneyQuoteSource(options: EastmoneyQuoteOptions = {}): QuoteSource {
  const sourceId = "eastmoney";
  const baseUrls = options.baseUrl ? [options.baseUrl] : QUOTE_BASE_URLS;
  const doFetch = options.fetch ?? fetch;
  const batchSize = options.batchSize ?? BATCH_SIZE;
  const minIntervalMs = options.minIntervalMs ?? MIN_INTERVAL_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? 5_000;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let lastStartMs = -Infinity;
  // 同源并发上限 1：批次串行，跨调用也排队，保证最小间隔对所有请求生效。
  let queue: Promise<unknown> = Promise.resolve();

  async function requestBatch(baseUrl: string, ids: readonly string[], signal: AbortSignal): Promise<Map<string, QuoteOutcome>> {
    const results = new Map<string, QuoteOutcome>();
    const failAll = (issue: FetchIssue) => {
      for (const id of ids) results.set(id, { ok: false, error: issue });
      return results;
    };
    const url = `${baseUrl}?fltt=2&fields=${FIELDS}&secids=${ids.map(secidOf).join(",")}`;
    const wait = minIntervalMs - (now() - lastStartMs);
    if (wait > 0) await sleep(wait);
    lastStartMs = now();

    let status: number;
    let headers: (name: string) => string | null;
    let text: string;
    try {
      // 供应商不提供单股状态字段：HTTP 200 不等于每只都成功，逐项校验。
      const response = await doFetch(url, { headers: HEADERS, signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]) });
      status = response.status;
      headers = (name) => response.headers.get(name);
      text = await response.text();
    } catch (error) {
      return failAll(networkIssue(error));
    }
    if (status !== 200) return failAll(issueOfStatus(status, headers));
    if (!text.trim()) return failAll({ kind: "unavailable", httpStatus: "empty-reply" } as FetchIssue);
    const receivedAtMs = now();

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return failAll({ kind: "bad-payload" });
    }
    const envelope = payload as { rc?: unknown; data?: { diff?: unknown } | null } | null;
    if (!envelope || typeof envelope !== "object" || envelope.rc !== 0) return failAll({ kind: "unavailable" });
    const diff = envelope.data?.diff;
    if (!Array.isArray(diff)) return failAll({ kind: "bad-payload" });

    const bySecid = new Map<string, Record<string, unknown>>();
    for (const item of diff) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      if (typeof row.f12 === "string" && /^\d{6}$/.test(row.f12) && (row.f13 === 0 || row.f13 === 1)) bySecid.set(`${row.f13}.${row.f12}`, row);
    }

    const hostname = new URL(baseUrl).hostname;
    const mode = hostname === "push2.eastmoney.com" ? "current" : hostname.startsWith("push2delay") ? "delayed" : "unknown";
    for (const id of ids) {
      const [exchange, code] = id.split(":") as [StockExchange, string];
      const row = bySecid.get(secidOf(id) ?? "");
      const asOfMs = typeof row?.f124 === "number" && Number.isFinite(row.f124) && row.f124 > 0 ? row.f124 * 1_000 : null;
      const feedMode = mode === "current" && (asOfMs === null || receivedAtMs < asOfMs || receivedAtMs - asOfMs > 5_000) ? "delayed" : mode;
      const quote = row ? parseItem(row, id, receivedAtMs, sourceId, feedMode) : null;
      if (!quote) {
        results.set(id, { ok: false, error: { kind: "bad-payload" } });
        continue;
      }
      const name = typeof row?.f14 === "string" && row.f14.trim() !== "" ? row.f14.trim() : null;
      const stock: Stock = { id, exchange, code, name, status: name ? "active" : "pending" };
      results.set(id, { ok: true, value: { stock, quote } });
    }
    return results;
  }

  return {
    sourceId,
    fetchQuotes(ids: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, QuoteOutcome>> {
      const task = queue.then(async () => {
        const results = new Map<string, QuoteOutcome>();
        const requested = [...new Set(ids)];
        let limited = false;
        for (let index = 0; index < requested.length; index += batchSize) {
          const batch = requested.slice(index, index + batchSize);
          for (const id of batch) {
            // 遇 429 不再继续压后续批次；下一轮何时重试由调用方根据 retryAfterMs 决定（#6）。
            if (limited) results.set(id, { ok: false, error: { kind: "rate-limited" } });
            else if (!secidOf(id)) results.set(id, { ok: false, error: { kind: "unsupported" } });
          }
          const valid = batch.filter((id) => secidOf(id));
          if (limited || valid.length === 0) continue;
          let unresolved = valid;
          for (const baseUrl of baseUrls) {
            const outcomes = await requestBatch(baseUrl, unresolved, signal);
            unresolved = [];
            for (const [id, outcome] of outcomes) {
              if (outcome.ok) results.set(id, outcome);
              else {
                results.set(id, outcome);
                if (outcome.error.kind === "rate-limited") limited = true;
                else if (outcome.error.kind === "unavailable" || outcome.error.kind === "timeout") unresolved.push(id);
              }
            }
            if (limited || unresolved.length === 0) break;
          }
        }
        return results;
      });
      queue = task.catch(() => undefined);
      return task;
    },
  };
}

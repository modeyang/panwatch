import type { Bar, FeedMode, FetchIssue, QuoteOutcome, Result, Stock, StockExchange } from "../../engine/src/domain.ts";
import type { BarQuery, BarSource, QuoteSource } from "../../engine/src/ports.ts";

const DEFAULT_BASE_URL = "https://qt.gtimg.cn/q=";
const HEADERS = { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", Referer: "https://gu.qq.com/" };

function networkIssue(error: unknown): FetchIssue {
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) return { kind: "timeout" };
  const cause = error instanceof Error ? error.cause as { code?: string } | undefined : undefined;
  return cause && ["UND_ERR_SOCKET", "ECONNRESET"].includes(cause.code ?? "") ? { kind: "unavailable", httpStatus: "empty-reply" } as FetchIssue : { kind: "unavailable" };
}
// 备源最小实现：字段口径按 #1 实测（0 起编号 1 名称、2 代码、3 价格、30 时间、32 涨跌幅百分数）。
const BATCH_SIZE = 20;
const KLINE_BASE_URL = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get";
const DAY_MS = 86_400_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const KLINE_MAX_COUNT = 2_000;

export interface TencentQuoteOptions {
  baseUrl?: string;
  feedMode?: FeedMode;
  fetch?: typeof fetch;
  batchSize?: number;
  requestTimeoutMs?: number;
  now?: () => number;
}

function scaled(value: string | undefined, factor: number): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  const result = Math.round(parsed * factor);
  return Number.isSafeInteger(result) ? result : null;
}

// 字段 30 为 YYYYMMDDHHmmss 的上海时间；换算成 Unix 毫秒。
function asOfMsOf(value: string | undefined): number | null {
  const parts = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(value ?? "");
  if (!parts) return null;
  const [, year, month, day, hour, minute, second] = parts;
  return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour) - 8, Number(minute), Number(second));
}

export interface TencentBarOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  requestTimeoutMs?: number;
  now?: () => number;
  maxCount?: number;
}

function validTradeDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// 腾讯 day 行是 [date, open, close, high, low, volume]；volume 实测为“手”。
// 同一响应 qt 字段 38560/5679880937 反推每股均价约 1473 元：按股仅 0.57 亿元，
// 按手×100 则为 56.8 亿元，故×100 折成股；缺失或非正保持 null。
function volumeSharesOf(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text === "") return null;
  const volume = Number(text);
  if (!Number.isFinite(volume)) return undefined;
  if (volume <= 0) return null;
  const shares = Math.round(volume * 100);
  return Number.isSafeInteger(shares) ? shares : undefined;
}

export function createTencentBarSource(options: TencentBarOptions = {}): BarSource {
  const sourceId = "tencent";
  const baseUrl = options.baseUrl ?? KLINE_BASE_URL;
  const doFetch = options.fetch ?? fetch;
  const requestTimeoutMs = options.requestTimeoutMs ?? 8_000;
  const now = options.now ?? Date.now;
  const maxCount = options.maxCount ?? KLINE_MAX_COUNT;

  return {
    sourceId,
    // 接口没有起始日参数，只能从最新往回取 count 根：按“起始日到今天”的自然日数估算。
    async fetchDailyBars(query: BarQuery, signal: AbortSignal): Promise<Result<{ bars: readonly Bar[]; coveredFrom: string; coveredThrough: string }, FetchIssue>> {
      if (!/^(SSE|SZSE):\d{6}$/.test(query.stockId) || !validTradeDate(query.from) || !validTradeDate(query.to) || query.from > query.to) {
        return { ok: false, error: { kind: "unsupported" } };
      }
      const code = `${query.stockId.startsWith("SSE:") ? "sh" : "sz"}${query.stockId.slice(4)}`;
      const fetchedAtMs = now();
      const today = new Date(fetchedAtMs + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
      const span = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`)) / DAY_MS) + 1;
      const count = Math.min(maxCount, Math.max(1, span + 2));
      // 末尾空档 = 不复权；带 qfq 的前复权字段不在这里使用。
      const url = `${baseUrl}?param=${code},day,,,${count},`;

      let response: Response;
      try {
        response = await doFetch(url, { headers: HEADERS, signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]) });
      } catch (error) {
        return { ok: false, error: networkIssue(error) };
      }
      if (response.status !== 200) return { ok: false, error: { kind: response.status === 429 ? "rate-limited" : "unavailable" } };
      let text: string;
      try { text = await response.text(); } catch (error) { return { ok: false, error: networkIssue(error) }; }
      if (!text.trim()) return { ok: false, error: { kind: "unavailable", httpStatus: "empty-reply" } as FetchIssue };
      let payload: unknown;
      try { payload = JSON.parse(text); } catch { return { ok: false, error: { kind: "bad-payload" } }; }
      if (!payload || typeof payload !== "object" || !("code" in payload) || payload.code !== 0) return { ok: false, error: { kind: "unavailable" } };
      const data = "data" in payload && payload.data && typeof payload.data === "object" ? payload.data as Record<string, unknown> : null;
      const node = data?.[code];
      const rows = node && typeof node === "object" && "day" in node ? (node as { day?: unknown }).day : null;
      if (!Array.isArray(rows) || rows.length === 0) return { ok: false, error: { kind: "bad-payload" } };

      const bars: Bar[] = [];
      const issues: FetchIssue[] = [];
      for (const row of rows) {
        if (!Array.isArray(row) || row.length < 6 || typeof row[0] !== "string" || !validTradeDate(row[0])) {
          issues.push({ kind: "bad-payload" });
          continue;
        }
        if (row[0] < query.from || row[0] > query.to) continue;
        const prices = row.slice(1, 5).map((value) => typeof value === "string" && value.trim() !== "" ? Number(value) * 10_000 : Number.NaN);
        if (prices.some((value) => !Number.isFinite(value) || !Number.isSafeInteger(Math.round(value)))) {
          issues.push({ kind: "bad-payload" });
          continue;
        }
        const [open, close, high, low] = prices.map(Math.round);
        if (low > Math.min(open, close) || high < Math.max(open, close)) {
          issues.push({ kind: "bad-payload" });
          continue;
        }
        const volumeShares = volumeSharesOf(row[5]);
        if (volumeShares === undefined) {
          issues.push({ kind: "bad-payload" });
          continue;
        }
        bars.push({ stockId: query.stockId, period: "1d", tradeDate: row[0], open, high, low, close, volumeShares, adjustment: "none", sourceId, fetchedAtMs });
      }
      if (bars.length === 0) return { ok: false, error: { kind: "bad-payload" } };
      return { ok: true, value: { bars, coveredFrom: query.from, coveredThrough: query.to, ...(issues.length ? { issues } : {}) } };
    },
  };
}

export function createTencentQuoteSource(options: TencentQuoteOptions = {}): QuoteSource {
  const sourceId = "tencent";
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  const feedMode = options.feedMode ?? "unknown";
  const doFetch = options.fetch ?? fetch;
  const batchSize = options.batchSize ?? BATCH_SIZE;
  const requestTimeoutMs = options.requestTimeoutMs ?? 5_000;
  const now = options.now ?? Date.now;

  const codeOf = (id: string) => id.split(":")[1] ?? "";

  async function requestBatch(ids: readonly string[], signal: AbortSignal): Promise<Map<string, QuoteOutcome>> {
    const results = new Map<string, QuoteOutcome>();
    const failAll = (issue: FetchIssue) => {
      for (const id of ids) results.set(id, { ok: false, error: issue });
      return results;
    };
    const url = `${baseUrl}${ids.map((id) => `${id.startsWith("SSE:") ? "sh" : "sz"}${codeOf(id)}`).join(",")}`;
    const receivedAtMs = now();
    let status: number;
    let text: string;
    try {
      const response = await doFetch(url, { headers: HEADERS, signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]) });
      status = response.status;
      // 响应是 GBK；结构、代码、价格、时间校验不过就不用。
      text = new TextDecoder("gb18030").decode(await response.arrayBuffer());
    } catch (error) {
      return failAll(networkIssue(error));
    }
    if (status !== 200) return failAll({ kind: status === 429 ? "rate-limited" : "unavailable" });
    if (!text.trim()) return failAll({ kind: "unavailable", httpStatus: "empty-reply" } as FetchIssue);

    const byCode = new Map<string, string[]>();
    for (const line of text.split(";")) {
      // 变量名不是代码（实测存在非代码变量名），只能按字段 2 的代码匹配。
      const matched = /^v_[^=]+="(.*)"$/.exec(line.trim());
      if (matched) {
        const fields = matched[1].split("~");
        if (fields.length >= 33) byCode.set(fields[2], fields);
      }
    }

    for (const id of ids) {
      const exchange = id.split(":")[0] as StockExchange;
      const code = codeOf(id);
      const fields = byCode.get(code);
      const last = fields ? scaled(fields[3], 10_000) : null;
      if (!fields || last === null || last <= 0) {
        results.set(id, { ok: false, error: { kind: "bad-payload" } });
        continue;
      }
      const name = fields[1] ? fields[1].trim() : null;
      const stock: Stock = { id, exchange, code, name, status: name ? "active" : "pending" };
      results.set(id, {
        ok: true,
        value: { stock, quote: { stockId: id, last, changeBps: scaled(fields[32], 100), asOfMs: asOfMsOf(fields[30]), receivedAtMs, sourceId, feedMode } },
      });
    }
    return results;
  }

  return {
    sourceId,
    async fetchQuotes(ids: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, QuoteOutcome>> {
      const results = new Map<string, QuoteOutcome>();
      const requested = [...new Set(ids)];
      for (let index = 0; index < requested.length; index += batchSize) {
        const batch = requested.slice(index, index + batchSize);
        const unsupported = new Set(batch.filter((id) => !/^(SSE|SZSE):\d{6}$/.test(id)));
        for (const id of unsupported) results.set(id, { ok: false, error: { kind: "unsupported" } });
        const valid = batch.filter((id) => !unsupported.has(id));
        if (valid.length === 0) continue;
        for (const [id, outcome] of await requestBatch(valid, signal)) results.set(id, outcome);
      }
      return results;
    },
  };
}

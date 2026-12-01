import type { FeedMode, FetchIssue, QuoteOutcome, Stock, StockExchange } from "../../engine/src/domain.ts";
import type { QuoteSource } from "../../engine/src/ports.ts";

const DEFAULT_BASE_URL = "https://qt.gtimg.cn/q=";
// 备源最小实现：字段口径按 #1 实测（0 起编号 1 名称、2 代码、3 价格、30 时间、32 涨跌幅百分数）。
const BATCH_SIZE = 20;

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
      const response = await doFetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]) });
      status = response.status;
      // 响应是 GBK；结构、代码、价格、时间校验不过就不用。
      text = new TextDecoder("gb18030").decode(await response.arrayBuffer());
    } catch {
      return failAll({ kind: "timeout" });
    }
    if (status !== 200) return failAll({ kind: status === 429 ? "rate-limited" : "unavailable" });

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

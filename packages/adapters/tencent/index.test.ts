import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTencentQuoteSource } from "./index.ts";

// 夹具就是 GB18030 原文字节，直接当响应体用。
const encoded = readFileSync(new URL("./fixtures/qt-two.gbk", import.meta.url));

function fakeFetch(handler: (url: string) => Response) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    calls.push(String(input));
    return handler(String(input));
  }) as typeof fetch;
  return { calls, impl };
}

test("腾讯行情请求携带浏览器头，空响应和重置标记可区分超时", async () => {
  const headers: Headers[] = [];
  const responses = [new Response(""), new TypeError("fetch failed", { cause: { code: "UND_ERR_SOCKET" } }), new DOMException("timeout", "TimeoutError")];
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    headers.push(new Headers(init?.headers));
    const result = responses.shift()!;
    if (result instanceof Error) throw result;
    return result;
  }) as typeof fetch;
  const source = createTencentQuoteSource({ fetch: fetcher });
  for (const expected of [{ kind: "unavailable", httpStatus: "empty-reply" }, { kind: "unavailable", httpStatus: "empty-reply" }, { kind: "timeout" }]) {
    const result = (await source.fetchQuotes(["SSE:600000"], AbortSignal.timeout(1_000))).get("SSE:600000");
    assert.deepEqual(result, { ok: false, error: expected });
  }
  for (const header of headers) {
    assert.match(header.get("user-agent") ?? "", /Chrome/);
    assert.equal(header.get("referer"), "https://gu.qq.com/");
  }
});

test("parses the recorded GBK sample into 万分之一元 and 基点", async () => {
  const { calls, impl } = fakeFetch(() => new Response(encoded));
  const outcomes = await createTencentQuoteSource({ fetch: impl }).fetchQuotes(["SSE:600000", "SZSE:300750"], AbortSignal.timeout(1_000));
  const sse = outcomes.get("SSE:600000");
  const szse = outcomes.get("SZSE:300750");
  assert.ok(sse?.ok && szse?.ok);
  assert.deepEqual([sse.value.stock.name, sse.value.quote.last, sse.value.quote.changeBps], ["浦发银行", 102_000, -29]);
  assert.deepEqual([szse.value.stock.name, szse.value.quote.last, szse.value.quote.changeBps], ["宁德时代", 2_209_900, 100]);
  // 字段 30 的 20261201141636 按上海时间解释。
  assert.equal(sse.value.quote.asOfMs, Date.UTC(2026, 11, 1, 6, 16, 36));
  assert.equal(sse.value.quote.feedMode, "unknown");
  assert.match(calls[0], /q=sh600000,sz\d{6}$/);
});

test("fails a code missing from the response without touching others", async () => {
  const { impl } = fakeFetch(() => new Response(encoded));
  const outcomes = await createTencentQuoteSource({ fetch: impl }).fetchQuotes(["SSE:600000", "SSE:600519"], AbortSignal.timeout(1_000));
  assert.ok(outcomes.get("SSE:600000")?.ok);
  assert.deepEqual(outcomes.get("SSE:600519"), { ok: false, error: { kind: "bad-payload" } });
});

test("maps 429 and non-2xx into failure kinds for the whole batch", async () => {
  for (const [status, kind] of [[429, "rate-limited"], [502, "unavailable"]] as const) {
    const { impl } = fakeFetch(() => new Response("", { status }));
    const outcomes = await createTencentQuoteSource({ fetch: impl }).fetchQuotes(["SSE:600000"], AbortSignal.timeout(1_000));
    assert.deepEqual(outcomes.get("SSE:600000"), { ok: false, error: { kind } });
  }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createEastmoneyQuoteSource } from "./index.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const two = fixture("ulist-two.json");
const ids81 = (JSON.parse(fixture("ulist-81.json")) as { data: { diff: { f12: string; f13: number }[] } }).data.diff.map(
  (item) => `${item.f13 === 1 ? "SSE" : "SZSE"}:${item.f12}`,
);

function fakeFetch(handler: (url: string, index: number) => Response | Promise<Response>) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    calls.push(String(input));
    return handler(String(input), calls.length - 1);
  }) as typeof fetch;
  return { calls, impl };
}

const json = (body: string, init?: ResponseInit) => new Response(body, { status: 200, ...init });
const noWait = { minIntervalMs: 0 };

test("请求携带浏览器头，空响应与连接重置不误判为超时", async () => {
  const headers: Headers[] = [];
  const responses = [new Response(""), new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }), new DOMException("timeout", "TimeoutError")];
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    headers.push(new Headers(init?.headers));
    const result = responses.shift()!;
    if (result instanceof Error) throw result;
    return result;
  }) as typeof fetch;
  const source = createEastmoneyQuoteSource({ baseUrl: "https://push2.eastmoney.com/api/qt/ulist.np/get", fetch: fetcher, ...noWait });
  for (const expected of [{ kind: "unavailable", httpStatus: "empty-reply" }, { kind: "unavailable", httpStatus: "empty-reply" }, { kind: "timeout" }]) {
    const result = (await source.fetchQuotes(["SSE:600000"], AbortSignal.timeout(1_000))).get("SSE:600000");
    assert.deepEqual(result, { ok: false, error: expected });
  }
  for (const header of headers) {
    assert.match(header.get("user-agent") ?? "", /Chrome/);
    assert.equal(header.get("referer"), "https://quote.eastmoney.com/");
  }
});

test("maps a recorded two-stock sample into 万分之一元 and 基点", async () => {
  const { impl } = fakeFetch(() => json(two));
  const source = createEastmoneyQuoteSource({ fetch: impl, ...noWait });
  const outcomes = await source.fetchQuotes(["SSE:600000", "SZSE:300750"], AbortSignal.timeout(1_000));
  const sse = outcomes.get("SSE:600000");
  const szse = outcomes.get("SZSE:300750");
  assert.ok(sse?.ok && szse?.ok);
  assert.deepEqual(
    { id: sse.value.stock.id, name: sse.value.stock.name, exchange: sse.value.stock.exchange, status: sse.value.stock.status },
    { id: "SSE:600000", name: "浦发银行", exchange: "SSE", status: "active" },
  );
  // 10.20 元 → 102000；-0.29% → -29 基点；f124 是 epoch 秒，转毫秒。
  assert.deepEqual(
    { last: sse.value.quote.last, changeBps: sse.value.quote.changeBps, asOfMs: sse.value.quote.asOfMs, feedMode: sse.value.quote.feedMode },
    { last: 102_000, changeBps: -29, asOfMs: 1_796_105_796_000, feedMode: "delayed" },
  );
  assert.deepEqual([szse.value.quote.last, szse.value.quote.changeBps], [2_209_900, 100]);
});

test("tries quote hosts in order and marks push2 current only when supplier time is within five seconds", async () => {
  const now = Date.UTC(2026, 11, 2, 3, 30);
  const calls: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(new URL(url).hostname);
    return url.includes("push2.eastmoney.com") ? new Response("") : json(two.replaceAll("1796105796", String((now - 2_000) / 1_000)));
  }) as typeof fetch;
  const source = createEastmoneyQuoteSource({ fetch: fetcher, now: () => now, ...noWait });
  const fallback = (await source.fetchQuotes(["SSE:600000"], AbortSignal.timeout(1_000))).get("SSE:600000");
  assert.deepEqual(calls, ["push2.eastmoney.com", "push2delay2.eastmoney.com"]);
  assert.ok(fallback?.ok);
  if (fallback?.ok) assert.equal(fallback.value.quote.feedMode, "delayed");

  const currentFetcher = (async () => json(two.replaceAll("1796105796", String(now / 1_000)))) as typeof fetch;
  const current = (await createEastmoneyQuoteSource({ fetch: currentFetcher, now: () => now, ...noWait }).fetchQuotes(["SSE:600000"], AbortSignal.timeout(1_000))).get("SSE:600000");
  assert.ok(current?.ok);
  if (current?.ok) assert.equal(current.value.quote.feedMode, "current");

  const delayedFetcher = (async () => json(two.replaceAll("1796105796", String((now - 5_001) / 1_000)))) as typeof fetch;
  const stale = (await createEastmoneyQuoteSource({ fetch: delayedFetcher, now: () => now, ...noWait }).fetchQuotes(["SSE:600000"], AbortSignal.timeout(1_000))).get("SSE:600000");
  assert.ok(stale?.ok);
  if (stale?.ok) assert.equal(stale.value.quote.feedMode, "delayed");
});

test("request carries fltt=2 and the verified field list", async () => {
  const { calls, impl } = fakeFetch(() => json(two));
  await createEastmoneyQuoteSource({ fetch: impl, ...noWait }).fetchQuotes(["SSE:600000"], AbortSignal.timeout(1_000));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /[?&]fltt=2(&|$)/);
  assert.match(calls[0], /fields=f12,f13,f14,f2,f3,f124/);
  assert.match(calls[0], /secids=1\.600000$/);
});

test("missing item and zero price of a batch fail only those stocks", async () => {
  const { impl } = fakeFetch(() => json(fixture("ulist-partial-68-of-81.json")));
  const requested = Array.from({ length: 81 }, (_, index) => `SSE:${600000 + index}`);
  const outcomes = await createEastmoneyQuoteSource({ fetch: impl, ...noWait, batchSize: 100 }).fetchQuotes(requested, AbortSignal.timeout(1_000));
  assert.equal(outcomes.size, 81);
  const failed = [...outcomes.entries()].filter(([, outcome]) => !outcome.ok);
  // 13 项供应商没返回，10 项返回了但价格为 0，其余 58 项不受影响。
  assert.equal(failed.length, 23);
  for (const outcome of failed.map(([, value]) => value)) assert.deepEqual(outcome, { ok: false, error: { kind: "bad-payload" } });
  assert.ok(outcomes.get("SSE:600013")?.ok === false);
  const ok = outcomes.get("SSE:600000");
  assert.ok(ok?.ok);
  assert.deepEqual([ok.value.stock.code, ok.value.quote.last], ["600000", 102_000]);
});

test("keeps leading zero codes and resolves the market from f13", async () => {
  const { impl } = fakeFetch(() => json(fixture("ulist-81.json")));
  const outcomes = await createEastmoneyQuoteSource({ fetch: impl, ...noWait }).fetchQuotes(ids81, AbortSignal.timeout(1_000));
  const ok = outcomes.get("SZSE:000002");
  assert.ok(ok?.ok);
  assert.deepEqual([ok.value.stock.code, ok.value.stock.name], ["000002", "万  科Ａ"]);
  assert.ok((ok.value.quote.last ?? 0) > 0);
  assert.equal([...outcomes.values()].filter((outcome) => !outcome.ok).length, 0);
});

test("missing, non-numeric and empty fields are bad-payload without zero filling", async () => {
  const { impl } = fakeFetch(() => json(fixture("ulist-bad-fields.json")));
  const outcomes = await createEastmoneyQuoteSource({ fetch: impl, ...noWait }).fetchQuotes(
    ["SSE:600000", "SZSE:000001", "SZSE:300750"],
    AbortSignal.timeout(1_000),
  );
  assert.deepEqual(outcomes.get("SSE:600000"), { ok: false, error: { kind: "bad-payload" } });
  assert.deepEqual(outcomes.get("SZSE:000001"), { ok: false, error: { kind: "bad-payload" } });
  const partial = outcomes.get("SZSE:300750");
  assert.ok(partial?.ok);
  // 涨跌幅与供应商时间缺失就保持 null，不补 0。
  assert.deepEqual([partial.value.quote.changeBps, partial.value.quote.asOfMs, partial.value.quote.last], [null, null, 2_209_900]);
});

test("empty diff, data null and rc != 0 fail the whole batch with distinct kinds", async () => {
  for (const [name, kind] of [
    ["ulist-empty.json", "bad-payload"],
    ["ulist-rc-nonzero.json", "unavailable"],
  ] as const) {
    const { impl } = fakeFetch(() => json(fixture(name)));
    const outcomes = await createEastmoneyQuoteSource({ fetch: impl, ...noWait }).fetchQuotes(["SSE:600000"], AbortSignal.timeout(1_000));
    assert.deepEqual(outcomes.get("SSE:600000"), { ok: false, error: { kind } }, name);
  }
  const { impl } = fakeFetch(() => json('{"rc":0,"data":{"total":0,"diff":[]}}'));
  const outcomes = await createEastmoneyQuoteSource({ fetch: impl, ...noWait }).fetchQuotes(["SSE:600000"], AbortSignal.timeout(1_000));
  assert.deepEqual(outcomes.get("SSE:600000"), { ok: false, error: { kind: "bad-payload" } });
});

test("splits more than 80 secids into serial batches", async () => {
  const { calls, impl } = fakeFetch(() => json(two));
  await createEastmoneyQuoteSource({ fetch: impl, ...noWait }).fetchQuotes(ids81, AbortSignal.timeout(1_000));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((url) => (url.match(/secids=([^&]*)/)?.[1] ?? "").split(",").length), [80, 1]);
});

test("maps 429 with Retry-After, timeouts and 5xx into distinct kinds", async () => {
  const cases = [
    [() => json("", { status: 429, headers: { "Retry-After": "2" } }), { kind: "rate-limited", retryAfterMs: 2_000 }],
    [() => json("", { status: 503 }), { kind: "unavailable" }],
    [() => { throw new Error("network down"); }, { kind: "unavailable" }],
    [() => { throw Object.assign(new Error("aborted"), { name: "TimeoutError" }); }, { kind: "timeout" }],
    [() => json("<html>not json</html>"), { kind: "bad-payload" }],
  ] as const;
  for (const [handler, error] of cases) {
    const { impl } = fakeFetch(handler);
    const outcomes = await createEastmoneyQuoteSource({ fetch: impl, ...noWait }).fetchQuotes(["SSE:600000"], AbortSignal.timeout(1_000));
    assert.deepEqual(outcomes.get("SSE:600000"), { ok: false, error });
  }
});

test("waits the minimum interval between batches and reports unsupported ids", async () => {
  const sleeps: number[] = [];
  const { impl } = fakeFetch(() => json(two));
  const source = createEastmoneyQuoteSource({
    fetch: impl,
    minIntervalMs: 1_050,
    now: () => 0,
    sleep: async (ms) => { sleeps.push(ms); },
  });
  const outcomes = await source.fetchQuotes([...ids81, "SSE:12345"], AbortSignal.timeout(1_000));
  assert.deepEqual(sleeps, [1_050]);
  assert.deepEqual(outcomes.get("SSE:12345"), { ok: false, error: { kind: "unsupported" } });
});

test("a 429 stops the remaining batches of the round", async () => {
  const { calls, impl } = fakeFetch(() => new Response("", { status: 429, headers: { "Retry-After": "5" } }));
  const outcomes = await createEastmoneyQuoteSource({ fetch: impl, ...noWait, batchSize: 2 }).fetchQuotes(
    ["SSE:600000", "SSE:600001", "SSE:600002", "SSE:600003"],
    AbortSignal.timeout(1_000),
  );
  assert.equal(calls.length, 1);
  assert.deepEqual([...outcomes.values()].map((outcome) => (outcome.ok ? "ok" : outcome.error.kind)), [
    "rate-limited",
    "rate-limited",
    "rate-limited",
    "rate-limited",
  ]);
});

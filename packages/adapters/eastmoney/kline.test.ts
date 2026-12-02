import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createEastmoneyBarSource } from "./index.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const query = { stockId: "SSE:600519", from: "2026-11-01", to: "2026-12-01" };
function sourceFor(body: unknown, status = 200) {
  const calls: string[] = [];
  const source = createEastmoneyBarSource({
    minIntervalMs: 0,
    fetch: (async (input: string | URL | Request) => { calls.push(String(input)); return new Response(JSON.stringify(body), { status }); }) as typeof fetch,
  });
  return { source, calls };
}

test("K 线请求带东财 Referer 和浏览器 UA", async () => {
  let headers: Headers | undefined;
  const source = createEastmoneyBarSource({ minIntervalMs: 0, fetch: (async (_input: string | URL | Request, init?: RequestInit) => { headers = new Headers(init?.headers); return new Response(JSON.stringify(fixture("kline-synthetic.json"))); }) as typeof fetch });
  await source.fetchDailyBars(query, AbortSignal.timeout(1_000));
  assert.match(headers?.get("user-agent") ?? "", /Chrome/);
  assert.equal(headers?.get("referer"), "https://quote.eastmoney.com/");
});

test("parses only valid OHLC bars and leaves unverified volume units null", async () => {
  const { source, calls } = sourceFor(fixture("kline-synthetic.json"));
  const result = await source.fetchDailyBars(query, AbortSignal.timeout(1_000));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value.bars.map(({ tradeDate, open, high, low, close, volumeShares }) => ({ tradeDate, open, high, low, close, volumeShares })), [
    { tradeDate: "2026-12-01", open: 15_000_000, high: 15_150_000, low: 14_950_000, close: 15_123_400, volumeShares: null },
    { tradeDate: "2026-11-30", open: 14_900_000, high: 15_100_000, low: 14_800_000, close: 15_000_000, volumeShares: null },
    { tradeDate: "2026-11-27", open: 14_700_000, high: 14_980_000, low: 14_600_000, close: 14_950_000, volumeShares: null },
  ]);
  assert.match(calls[0], /secid=1\.600519/);
  assert.match(calls[0], /klt=101/);
  assert.match(calls[0], /fqt=0/);
  assert.match(calls[0], /end=20261201/);
  assert.match(calls[0], /lmt=31/);
});

test("empty, missing, non-numeric and invalid OHLC responses are bad-payload", async () => {
  for (const body of [{ rc: 0, data: { klines: [] } }, { rc: 0, data: {} }, { rc: 0, data: { klines: ["2026-11-30,1490,nope,1510,1480,980,1,2,3"] } }]) {
    const { source } = sourceFor(body);
    assert.deepEqual(await source.fetchDailyBars(query, AbortSignal.timeout(1_000)), { ok: false, error: { kind: "bad-payload" } });
  }
  const { source } = sourceFor(fixture("kline-invalid.json"));
  const mixed = await source.fetchDailyBars(query, AbortSignal.timeout(1_000));
  assert.equal(mixed.ok, true);
  if (mixed.ok) {
    assert.deepEqual(mixed.value.bars.map(({ tradeDate, open, high, low, close }) => ({ tradeDate, open, high, low, close })), [{ tradeDate: "2026-11-30", open: 14_900_000, high: 15_100_000, low: 14_800_000, close: 15_000_000 }]);
    assert.deepEqual(mixed.value.issues, [{ kind: "bad-payload" }]);
  }
});

test("classifies timeout, rate limit and unavailable responses", async () => {
  const cases = [
    { response: () => new Response("", { status: 429, headers: { "Retry-After": "2" } }), expected: { kind: "rate-limited", retryAfterMs: 2_000 } },
    { response: () => new Response("", { status: 503 }), expected: { kind: "unavailable" } },
  ] as const;
  for (const { response, expected } of cases) {
    const source = createEastmoneyBarSource({ minIntervalMs: 0, fetch: (async () => response()) as typeof fetch });
    assert.deepEqual(await source.fetchDailyBars(query, AbortSignal.timeout(1_000)), { ok: false, error: expected });
  }
  const timeout = createEastmoneyBarSource({ minIntervalMs: 0, fetch: (async () => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }) as typeof fetch });
  assert.deepEqual(await timeout.fetchDailyBars(query, AbortSignal.timeout(1_000)), { ok: false, error: { kind: "timeout" } });
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTencentBarSource } from "./index.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const AT = Date.parse("2026-12-01T16:00:00+08:00");

function sourceFor(body: string, status = 200) {
  const calls: string[] = [];
  const source = createTencentBarSource({
    fetch: (async (input: string | URL | Request) => { calls.push(String(input)); return new Response(body, { status }); }) as typeof fetch,
    now: () => AT,
  });
  return { source, calls };
}

test("腾讯 K 线请求携带浏览器 UA 与 Referer", async () => {
  let headers: Headers | undefined;
  const source = createTencentBarSource({ fetch: (async (_input: string | URL | Request, init?: RequestInit) => { headers = new Headers(init?.headers); return new Response(fixture("kline-600519.json")); }) as typeof fetch });
  await source.fetchDailyBars({ stockId: "SSE:600519", from: "2026-11-25", to: "2026-11-26" }, AbortSignal.timeout(1_000));
  assert.match(headers?.get("user-agent") ?? "", /Chrome/);
  assert.equal(headers?.get("referer"), "https://gu.qq.com/");
});

test("parses date,open,close,high,low order and converts 手 to shares", async () => {
  const { source, calls } = sourceFor(fixture("kline-600519.json"));
  const result = await source.fetchDailyBars({ stockId: "SSE:600519", from: "2026-11-25", to: "2026-11-26" }, AbortSignal.timeout(1_000));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value.bars.map(({ tradeDate, open, close, high, low, volumeShares }) => ({ tradeDate, open, close, high, low, volumeShares })), [
    { tradeDate: "2026-11-25", open: 14_580_000, close: 14_748_400, high: 14_800_000, low: 14_470_000, volumeShares: 4_667_400 },
    { tradeDate: "2026-11-26", open: 14_700_000, close: 14_690_000, high: 14_730_000, low: 14_560_000, volumeShares: 3_240_800 },
  ]);
  // 若把第三、四列当 high/low，会得到 high=1474.840 < close=1480.000；真实顺序下 high 必须更大。
  assert.ok(result.value.bars[0].high > result.value.bars[0].close);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^https:\/\/web\.ifzq\.gtimg\.cn\/appstock\/app\/fqkline\/get\?param=sh600519,day,,,9,$/);
  assert.doesNotMatch(calls[0], /qfq/);
});

test("filters rows outside the requested window and keeps unadjusted metadata", async () => {
  const { source } = sourceFor(fixture("kline-600519.json"));
  const result = await source.fetchDailyBars({ stockId: "SSE:600519", from: "2026-11-27", to: "2026-11-27" }, AbortSignal.timeout(1_000));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value.bars.map((bar) => bar.tradeDate), ["2026-11-27"]);
  assert.deepEqual([result.value.bars[0].adjustment, result.value.bars[0].sourceId], ["none", "tencent"]);
});

test("empty, missing, non-numeric and invalid OHLC data fail or drop the row", async () => {
  const bodies = [
    '{"code":0,"data":{"sh600519":{"day":[]}}}',
    '{"code":0,"data":{}}',
    '{"code":1,"msg":"error","data":{}}',
    '{"code":0,"data":{"sh600519":{"day":[["2026-11-26","1470.000","nope","1473.000","1456.000","32408.000"]]}}}',
    '{"code":0,"data":{"sh600519":{"day":[["2026-11-27","1470.000","1460.000","1480.000","1475.000","46000.000"]]}}}',
  ];
  for (const body of bodies) {
    const { source } = sourceFor(body);
    const result = await source.fetchDailyBars({ stockId: "SSE:600519", from: "2026-11-26", to: "2026-11-27" }, AbortSignal.timeout(1_000));
    assert.equal(result.ok, false, body);
  }
  const { source } = sourceFor(fixture("kline-invalid.json"));
  const mixed = await source.fetchDailyBars({ stockId: "SSE:600519", from: "2026-11-26", to: "2026-11-30" }, AbortSignal.timeout(1_000));
  assert.equal(mixed.ok, true);
  if (!mixed.ok) return;
  assert.deepEqual(mixed.value.bars.map(({ tradeDate, volumeShares }) => ({ tradeDate, volumeShares })), [
    { tradeDate: "2026-11-26", volumeShares: 3_240_800 },
    { tradeDate: "2026-11-30", volumeShares: null },
  ]);
  assert.deepEqual(mixed.value.issues, [{ kind: "bad-payload" }]);
});

test("maps HTTP failures and timeouts to distinct kinds", async () => {
  for (const [status, kind] of [[429, "rate-limited"], [503, "unavailable"]] as const) {
    const { source } = sourceFor("", status);
    const result = await source.fetchDailyBars({ stockId: "SSE:600519", from: "2026-11-26", to: "2026-11-27" }, AbortSignal.timeout(1_000));
    assert.deepEqual(result, { ok: false, error: { kind } });
  }
  const timeout = createTencentBarSource({ now: () => AT, fetch: (async () => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }) as typeof fetch });
  assert.deepEqual(await timeout.fetchDailyBars({ stockId: "SSE:600519", from: "2026-11-26", to: "2026-11-27" }, AbortSignal.timeout(1_000)), { ok: false, error: { kind: "timeout" } });
});

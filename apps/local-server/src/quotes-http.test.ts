import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";
import { openGroupStore } from "../../../packages/adapters/sqlite/store.ts";
import { createGroupEngine } from "../../../packages/engine/src/index.ts";
import { createQuoteEngine } from "../../../packages/engine/src/quotes.ts";
import type { QuoteOutcome, Stock } from "../../../packages/engine/src/domain.ts";
import type { QuoteSource } from "../../../packages/engine/src/ports.ts";
import { createHttpServer } from "./http.ts";

// 2026-12-01 14:16:36 北京时间，周二交易时段，用来固定状态判定。
const Q = Date.UTC(2026, 11, 1, 6, 16, 36);

function call(port: number, path: string, options: { method?: string; origin?: string } = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: {
      Host: `127.0.0.1:${port}`,
      ...(options.origin ? { Origin: options.origin } : {}),
    } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("manual refresh updates quotes, names and per-stock failure state", async () => {
  const store = openGroupStore(":memory:");
  const groups = createGroupEngine(store);
  const added = groups.addStock("default", "SSE", "600000");
  assert.ok(added.ok);
  let failing = false;
  let fetchCount = 0;
  const source: QuoteSource = {
    sourceId: "fake",
    async fetchQuotes(ids: readonly string[]): Promise<ReadonlyMap<string, QuoteOutcome>> {
      fetchCount++;
      const outcomes = new Map<string, QuoteOutcome>();
      for (const id of ids) {
        if (failing) {
          outcomes.set(id, { ok: false, error: { kind: "timeout" } });
          continue;
        }
        const [exchange, code] = id.split(":") as [Stock["exchange"], string];
        const stock: Stock = { id, exchange, code, name: "浦发银行", status: "active" };
        outcomes.set(id, { ok: true, value: { stock, quote: { stockId: id, last: 102_000, changeBps: -29, asOfMs: Q - 2_000, receivedAtMs: Q, sourceId: "fake", feedMode: "current" } } });
      }
      return outcomes;
    },
  };
  const server = createHttpServer(groups, createQuoteEngine({ store, source, now: () => Q }));
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    const before = JSON.parse((await call(port, "/api/state")).body);
    assert.deepEqual([before.stocks[0].quote, before.stocks[0].lastError], [null, null]);
    await call(port, "/api/state");
    assert.equal(fetchCount, 0, "state reads must not call the quote source");

    const crossSite = await call(port, "/api/quotes/refresh", { method: "POST", origin: "https://evil.example" });
    assert.deepEqual([crossSite.status, JSON.parse(crossSite.body).error], [403, "invalid-origin"]);

    const refreshed = await call(port, "/api/quotes/refresh", { method: "POST", origin });
    assert.equal(refreshed.status, 200);
    assert.deepEqual(JSON.parse(refreshed.body).results, [{ stockId: "SSE:600000", error: null }]);
    const after = JSON.parse((await call(port, "/api/state")).body);
    assert.deepEqual(after.stocks[0].name, "浦发银行");
    assert.deepEqual(
      { last: after.stocks[0].quote.last, changeBps: after.stocks[0].quote.changeBps, status: after.stocks[0].quote.status, feedMode: after.stocks[0].quote.feedMode },
      { last: 102_000, changeBps: -29, status: "fresh", feedMode: "current" },
    );

    failing = true;
    const failed = JSON.parse((await call(port, "/api/quotes/refresh", { method: "POST", origin })).body);
    assert.deepEqual([failed.okCount, failed.failedCount, failed.results], [0, 1, [{ stockId: "SSE:600000", error: "timeout" }]]);
    const kept = JSON.parse((await call(port, "/api/state")).body);
    assert.deepEqual([kept.stocks[0].quote.last, kept.stocks[0].lastError], [102_000, "timeout"]);
    assert.equal(fetchCount, 2, "only the two allowed explicit POST refreshes made requests");
  } finally {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  }
});

test("refresh route is unavailable without a quote source wired", async () => {
  const store = openGroupStore(":memory:");
  const server = createHttpServer(createGroupEngine(store));
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    const response = await call(port, "/api/quotes/refresh", { method: "POST", origin: `http://127.0.0.1:${port}` });
    assert.deepEqual([response.status, JSON.parse(response.body).error], [503, "quotes-unavailable"]);
  } finally {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  }
});

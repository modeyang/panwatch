import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { readFileSync } from "node:fs";
import { openGroupStore } from "../../../packages/adapters/sqlite/store.ts";
import { createGroupEngine } from "../../../packages/engine/src/index.ts";
import { createHistoryEngine } from "../../../packages/engine/src/history.ts";
import { createMarketCalendar } from "../../../packages/adapters/system/calendar.ts";
import { createHttpServer } from "./http.ts";

test("日 K GET 不受 Origin 限制，网络失败时返回缺口", async () => {
  const store = openGroupStore(":memory:");
  const calendar = createMarketCalendar(JSON.parse(readFileSync(new URL("../data/calendar/cn-2026.json", import.meta.url), "utf8")));
  const history = createHistoryEngine({ store, calendar, now: () => Date.parse("2026-12-01T16:00:00+08:00"), source: { sourceId: "fake", async fetchDailyBars() { return { ok: false, error: { kind: "unavailable" } }; } } });
  const server = createHttpServer(createGroupEngine(store), undefined, undefined, history);
  try {
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/stocks/SSE:600519/bars?days=10`, { headers: { Origin: "https://other.example" } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { sourceId: "fake", bars: [], coverage: [], missing: { from: "2026-11-22", to: "2026-12-01" }, unavailable: true });
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/stocks/SSE:600519/bars?days=0`)).status, 400);
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); store.close(); }
});

import { createGroupEngine } from "../../../packages/engine/src/index.ts";
import { createQuoteEngine } from "../../../packages/engine/src/quotes.ts";
import { createAlertEngine } from "../../../packages/engine/src/alerts.ts";
import { createEastmoneyBarSource, createEastmoneyQuoteSource } from "../../../packages/adapters/eastmoney/index.ts";
import { createHistoryEngine } from "../../../packages/engine/src/history.ts";
import { createTencentBarSource, createTencentQuoteSource } from "../../../packages/adapters/tencent/index.ts";
import type { BarSource } from "../../../packages/engine/src/ports.ts";
import { openGroupStore } from "../../../packages/adapters/sqlite/store.ts";
import { createHttpServer } from "./http.ts";
import { readFileSync } from "node:fs";
import { createMarketCalendar } from "../../../packages/adapters/system/calendar.ts";
import { createScheduler } from "../../../packages/engine/src/scheduler.ts";

const port = Number(process.env.PORT ?? "3000");
const path = process.env.PANWATCH_DB ?? "panwatch.sqlite";
// 备源切换就用一个环境变量，不搞插件系统。
const source = process.env.PANWATCH_QUOTE_SOURCE === "tencent" ? createTencentQuoteSource() : createEastmoneyQuoteSource();

// 日 K 源：eastmoney | tencent | auto（默认）。auto 先东财，失败或空结果再腾讯；
// sourceId 跟随最近成功的源，缓存与覆盖仍按源隔离。
function selectBarSource(): BarSource {
  const mode = process.env.PANWATCH_BAR_SOURCE ?? "auto";
  const tencent = createTencentBarSource();
  if (mode === "tencent") return tencent;
  const eastmoney = createEastmoneyBarSource();
  if (mode === "eastmoney") return eastmoney;
  let active: BarSource | null = null;
  return {
    get sourceId() { return (active ?? eastmoney).sourceId; },
    async fetchDailyBars(query, signal) {
      const first = active ?? eastmoney;
      const result = await first.fetchDailyBars(query, signal);
      if (result.ok && result.value.bars.length > 0) return result;
      const fallback = await (first === eastmoney ? tencent : eastmoney).fetchDailyBars(query, signal);
      if (fallback.ok && fallback.value.bars.length > 0) active = first === eastmoney ? tencent : eastmoney;
      return fallback;
    },
  };
}
try {
  const store = openGroupStore(path);
  let engine: ReturnType<typeof createGroupEngine>;
  try {
    engine = createGroupEngine(store);
  } catch (error) {
    store.close();
    throw error;
  }
  const calendar = createMarketCalendar(JSON.parse(readFileSync(new URL("../data/calendar/cn-2026.json", import.meta.url), "utf8")));
  const clock = { nowMs: Date.now, after(delay: number, task: () => void) { const id = setTimeout(task, delay); return () => clearTimeout(id); } };
  store.pruneAlertEvents(Date.now());
  const alerts = createAlertEngine(store, calendar);
  const quotes = createQuoteEngine({ store, source, calendar, commitRound: (work) => store.transaction(work), evaluate: alerts.evaluate, clearBaselines: alerts.clearBaselines });
  const scheduler = createScheduler(clock, calendar, () => quotes.refresh());
  const history = createHistoryEngine({ store, source: selectBarSource(), calendar });
  const server = createHttpServer(engine, quotes, scheduler, history, alerts);
  server.on("error", (error) => {
    scheduler.stop();
    console.error(`服务启动失败：${error.message}`);
    store.close();
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    scheduler.start();
    console.log(`panwatch 已启动：http://127.0.0.1:${port}`);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => { scheduler.stop(); server.close(() => store.close()); });
  }
} catch (error) {
  console.error(`存储启动失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
